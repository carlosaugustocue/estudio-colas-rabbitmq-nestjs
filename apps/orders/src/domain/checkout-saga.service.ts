import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  INVENTORY_COMMANDS,
  ORDER_EVENTS,
  PAID_STATUSES,
  PAYMENT_COMMANDS,
  type ChargePaymentCommand,
  type MessageMetadata,
  type MessageTrace,
  type OrderStatus,
  type PaymentFailedPayload,
  type PaymentRefundFailedPayload,
  type PaymentRefundedPayload,
  type PaymentSucceededPayload,
  type RefundPaymentCommand,
  type StockReservationFailedPayload,
  type StockReservedPayload,
} from '@bookstore/contracts';
import { UNIT_OF_WORK, type UnitOfWork } from '@bookstore/common';
import { traceFrom } from '@bookstore/messaging';
import { orderEvent } from './orders.service.js';
import {
  AWAITING_PAYMENT,
  OPEN_UNPAID,
  ORDERS_PORTS,
  type OrdersRepository,
  type SagaMessenger,
  type SagaOrder,
  type TransitionOutcome,
} from './ports.js';

type Moved = Extract<TransitionOutcome, { kind: 'applied' | 'already' }>;

/** ¿El pedido está (ahora o desde antes) en el estado pedido? */
const moved = (o: TransitionOutcome): o is Moved =>
  o.kind === 'applied' || o.kind === 'already';

/** El pedido se cerró sin venta: lo que llegue tarde (stock o dinero) hay que devolverlo. */
const CLOSED_WITHOUT_SALE: readonly OrderStatus[] = [
  'EXPIRED',
  'CANCELLED',
  'PAYMENT_FAILED',
  'REJECTED',
];

export interface PaymentDeadline {
  orderId: string;
}

/**
 * Orquestador de la saga de checkout. Escucha las respuestas de inventory y
 * payments y decide el siguiente paso:
 *
 *   PENDING ─stock.reserved─▶ STOCK_RESERVED ─(payment.charge)─▶ PAYMENT_PENDING
 *      │                                                            │
 *      └─stock.reservation-failed─▶ REJECTED        payment.succeeded ─▶ CONFIRMED  (+ inventory.commit)
 *                                                   payment.failed    ─▶ PAYMENT_FAILED (+ inventory.release)
 *   (sin pago a tiempo) ─plazo vencido─▶ EXPIRED (+ inventory.release)
 *
 * Cada paso es "cambiar estado y luego publicar". Si la publicación falla, el
 * mensaje se reintenta: el estado ya cambió (outcome "already") y se vuelve a
 * publicar. Quien recibe es idempotente, así que repetir no hace daño.
 *
 * Cada paso es una unidad de trabajo: el cambio de estado del pedido y los
 * comandos o eventos que dispara se guardan juntos (outbox).
 *
 * Lo que llega tarde se compensa: una reserva para un pedido ya cerrado se
 * libera, y un pago aprobado para un pedido que ya no lo espera se devuelve.
 */
@Injectable()
export class CheckoutSagaService {
  private readonly logger = new Logger(CheckoutSagaService.name);

  constructor(
    @Inject(ORDERS_PORTS.REPOSITORY) private readonly orders: OrdersRepository,
    @Inject(ORDERS_PORTS.MESSENGER) private readonly messenger: SagaMessenger,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  onStockReserved(
    event: StockReservedPayload,
    meta: MessageMetadata,
  ): Promise<string> {
    return this.unitOfWork.run(async () => {
      const reserved = await this.orders.transition({
        orderId: event.orderId,
        from: ['PENDING'],
        to: 'STOCK_RESERVED',
        note: 'Stock reservado',
      });
      if (!moved(reserved)) {
        if (
          reserved.kind === 'ignored' &&
          CLOSED_WITHOUT_SALE.includes(reserved.current)
        ) {
          // Se canceló o venció mientras inventario reservaba: se devuelven las unidades.
          await this.messenger.command(
            INVENTORY_COMMANDS.RELEASE,
            { orderId: event.orderId, reason: `Pedido ${reserved.current}` },
            traceFrom(meta),
          );
          return 'late-reservation-released';
        }
        return this.skip('stock.reserved', event.orderId, reserved);
      }
      const order = reserved.order;
      if (!order.paymentMethod || !order.customerEmail) {
        // No debería pasar: el medio de pago solo se borra al llegar a un estado final.
        this.logger.error({
          msg: 'Pedido sin medio de pago',
          orderId: order.id,
        });
        return 'missing-payment-method';
      }

      const charge: ChargePaymentCommand = {
        orderId: order.id,
        customerId: order.customerId,
        customerEmail: order.customerEmail,
        amountCents: order.totalCents,
        currency: order.currency,
        paymentMethod: order.paymentMethod,
      };
      await this.messenger.command(
        PAYMENT_COMMANDS.CHARGE,
        charge,
        this.trace(order, meta),
      );
      await this.orders.transition({
        orderId: order.id,
        from: ['STOCK_RESERVED'],
        to: 'PAYMENT_PENDING',
        note: 'Cobro solicitado a pagos',
      });
      return 'charge-requested';
    });
  }

  onStockReservationFailed(
    event: StockReservationFailedPayload,
    meta: MessageMetadata,
  ): Promise<string> {
    return this.unitOfWork.run(async () => {
      const reason = 'No hay stock suficiente';
      const rejected = await this.orders.transition({
        orderId: event.orderId,
        from: ['PENDING'],
        to: 'REJECTED',
        note: reason,
        failureReason: reason,
        clearPaymentMethod: true,
      });
      if (!moved(rejected)) {
        return this.skip('stock.reservation-failed', event.orderId, rejected);
      }
      await this.messenger.event(
        ORDER_EVENTS.REJECTED,
        orderEvent(rejected.order, reason),
        this.trace(rejected.order, meta),
      );
      return 'rejected';
    });
  }

  onPaymentSucceeded(
    event: PaymentSucceededPayload,
    meta: MessageMetadata,
  ): Promise<string> {
    return this.unitOfWork.run(async () => {
      const confirmed = await this.orders.transition({
        orderId: event.orderId,
        from: AWAITING_PAYMENT,
        to: 'CONFIRMED',
        note: 'Pago aprobado',
        clearPaymentMethod: true,
      });
      if (!moved(confirmed)) {
        if (
          confirmed.kind === 'ignored' &&
          (PAID_STATUSES as readonly OrderStatus[]).includes(confirmed.current)
        ) {
          // El mismo pago repetido (RabbitMQ reentrega) con el pedido ya en
          // bodega o despachado: ya está cobrado, no hay nada que devolver.
          return this.skip('payment.succeeded', event.orderId, confirmed);
        }
        if (confirmed.kind === 'ignored') {
          // Cobró, pero el pedido ya no lo esperaba (venció, se canceló, se dio por fallido).
          const refund: RefundPaymentCommand = {
            orderId: event.orderId,
            reason: `Pago recibido con el pedido en ${confirmed.current}`,
          };
          await this.messenger.command(
            PAYMENT_COMMANDS.REFUND,
            refund,
            traceFrom(meta),
          );
          this.logger.warn({
            msg: 'Pago aprobado para un pedido que no lo esperaba: se devuelve',
            orderId: event.orderId,
            status: confirmed.current,
          });
          return 'late-payment-refunded';
        }
        return this.skip('payment.succeeded', event.orderId, confirmed);
      }
      const trace = this.trace(confirmed.order, meta);
      await this.messenger.command(
        INVENTORY_COMMANDS.COMMIT,
        { orderId: event.orderId },
        trace,
      );
      await this.messenger.event(
        ORDER_EVENTS.CONFIRMED,
        orderEvent(confirmed.order, null),
        trace,
      );
      return 'confirmed';
    });
  }

  onPaymentFailed(
    event: PaymentFailedPayload,
    meta: MessageMetadata,
  ): Promise<string> {
    return this.unitOfWork.run(async () => {
      const reason = `Pago rechazado (${event.reason})`;
      const failed = await this.orders.transition({
        orderId: event.orderId,
        from: AWAITING_PAYMENT,
        to: 'PAYMENT_FAILED',
        note: reason,
        failureReason: reason,
        clearPaymentMethod: true,
      });
      if (!moved(failed)) {
        return this.skip('payment.failed', event.orderId, failed);
      }
      const trace = this.trace(failed.order, meta);
      // Compensación: se devuelven las unidades que se habían apartado.
      await this.messenger.command(
        INVENTORY_COMMANDS.RELEASE,
        { orderId: event.orderId, reason },
        trace,
      );
      await this.messenger.event(
        ORDER_EVENTS.PAYMENT_FAILED,
        orderEvent(failed.order, reason),
        trace,
      );
      return 'payment-failed';
    });
  }

  /** Venció el plazo para pagar: si el pedido sigue sin cobrarse, se cierra y se libera el stock. */
  onPaymentDeadline(
    deadline: PaymentDeadline,
    meta: MessageMetadata,
  ): Promise<string> {
    return this.unitOfWork.run(async () => {
      const reason = 'No se completó el pago a tiempo';
      const expired = await this.orders.transition({
        orderId: deadline.orderId,
        from: OPEN_UNPAID,
        to: 'EXPIRED',
        note: reason,
        failureReason: reason,
        clearPaymentMethod: true,
      });
      if (!moved(expired)) {
        // Lo normal: el pedido ya se confirmó o se cerró antes del plazo.
        return expired.kind === 'ignored' ? 'already-settled' : expired.kind;
      }
      const trace = this.trace(expired.order, meta);
      await this.messenger.command(
        INVENTORY_COMMANDS.RELEASE,
        { orderId: deadline.orderId, reason },
        trace,
      );
      await this.messenger.event(
        ORDER_EVENTS.EXPIRED,
        orderEvent(expired.order, reason),
        trace,
      );
      return 'expired';
    });
  }

  onPaymentRefunded(
    event: PaymentRefundedPayload,
    meta: MessageMetadata,
  ): Promise<string> {
    return this.unitOfWork.run(async () => {
      const noted = await this.orders.addNote(
        event.orderId,
        'Dinero devuelto al cliente',
        meta.messageId,
      );
      return noted ? 'noted' : 'duplicate';
    });
  }

  onPaymentRefundFailed(
    event: PaymentRefundFailedPayload,
    meta: MessageMetadata,
  ): Promise<string> {
    return this.unitOfWork.run(async () => {
      this.logger.error({
        msg: 'No se pudo devolver el dinero: requiere revisión manual',
        orderId: event.orderId,
        reason: event.reason,
      });
      const noted = await this.orders.addNote(
        event.orderId,
        `La devolución falló (${event.reason}): requiere revisión manual`,
        meta.messageId,
      );
      return noted ? 'noted' : 'duplicate';
    });
  }

  /** El correlationId del pedido sigue viajando; la causa es el mensaje que se está procesando. */
  private trace(order: SagaOrder, meta: MessageMetadata): MessageTrace {
    return {
      correlationId: order.correlationId ?? meta.correlationId,
      causationId: traceFrom(meta).causationId,
    };
  }

  private skip(
    event: string,
    orderId: string,
    outcome: Exclude<TransitionOutcome, Moved>,
  ): string {
    this.logger.log({
      msg: 'Evento de la saga ignorado',
      event,
      orderId,
      reason:
        outcome.kind === 'ignored'
          ? `estado ${outcome.current}`
          : 'pedido no encontrado',
    });
    return outcome.kind;
  }
}
