import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  INVENTORY_COMMANDS,
  ORDER_EVENTS,
  PAYMENT_COMMANDS,
  type ChargePaymentCommand,
  type MessageMetadata,
  type MessageTrace,
  type PaymentFailedPayload,
  type PaymentSucceededPayload,
  type StockReservationFailedPayload,
  type StockReservedPayload,
} from '@bookstore/contracts';
import { traceFrom } from '@bookstore/messaging';
import { orderEvent } from './orders.service.js';
import {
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

/** Estados desde los que un resultado de pago todavía se acepta. */
const AWAITING_PAYMENT = ['STOCK_RESERVED', 'PAYMENT_PENDING'] as const;

/**
 * Orquestador de la saga de checkout. Escucha las respuestas de inventory y
 * payments y decide el siguiente paso:
 *
 *   PENDING ─stock.reserved─▶ STOCK_RESERVED ─(payment.charge)─▶ PAYMENT_PENDING
 *      │                                                            │
 *      └─stock.reservation-failed─▶ REJECTED        payment.succeeded ─▶ CONFIRMED  (+ inventory.commit)
 *                                                   payment.failed    ─▶ PAYMENT_FAILED (+ inventory.release)
 *
 * Cada paso es "cambiar estado y luego publicar". Si la publicación falla, el
 * mensaje se reintenta: el estado ya cambió (outcome "already") y se vuelve a
 * publicar. Quien recibe es idempotente, así que repetir no hace daño.
 */
@Injectable()
export class CheckoutSagaService {
  private readonly logger = new Logger(CheckoutSagaService.name);

  constructor(
    @Inject(ORDERS_PORTS.REPOSITORY) private readonly orders: OrdersRepository,
    @Inject(ORDERS_PORTS.MESSENGER) private readonly messenger: SagaMessenger,
  ) {}

  async onStockReserved(
    event: StockReservedPayload,
    meta: MessageMetadata,
  ): Promise<string> {
    const reserved = await this.orders.transition({
      orderId: event.orderId,
      from: ['PENDING'],
      to: 'STOCK_RESERVED',
      note: 'Stock reservado',
    });
    if (!moved(reserved)) {
      return this.skip('stock.reserved', event.orderId, reserved);
    }
    const order = reserved.order;
    if (!order.paymentToken) {
      // No debería pasar: el token solo se borra al llegar a un estado final.
      this.logger.error({ msg: 'Pedido sin token de pago', orderId: order.id });
      return 'missing-token';
    }

    const charge: ChargePaymentCommand = {
      orderId: order.id,
      customerId: order.customerId,
      amountCents: order.totalCents,
      currency: order.currency,
      paymentToken: order.paymentToken,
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
  }

  async onStockReservationFailed(
    event: StockReservationFailedPayload,
    meta: MessageMetadata,
  ): Promise<string> {
    const reason = 'No hay stock suficiente';
    const rejected = await this.orders.transition({
      orderId: event.orderId,
      from: ['PENDING'],
      to: 'REJECTED',
      note: reason,
      failureReason: reason,
      clearPaymentToken: true,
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
  }

  async onPaymentSucceeded(
    event: PaymentSucceededPayload,
    meta: MessageMetadata,
  ): Promise<string> {
    const confirmed = await this.orders.transition({
      orderId: event.orderId,
      from: AWAITING_PAYMENT,
      to: 'CONFIRMED',
      note: 'Pago aprobado',
      clearPaymentToken: true,
    });
    if (!moved(confirmed)) {
      if (confirmed.kind === 'ignored') {
        // Cobro aprobado para un pedido que ya no lo espera: hará falta un reembolso (fase 4).
        this.logger.warn({
          msg: 'Pago aprobado para un pedido que no lo esperaba',
          orderId: event.orderId,
          status: confirmed.current,
        });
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
  }

  async onPaymentFailed(
    event: PaymentFailedPayload,
    meta: MessageMetadata,
  ): Promise<string> {
    const reason = `Pago rechazado (${event.reason})`;
    const failed = await this.orders.transition({
      orderId: event.orderId,
      from: AWAITING_PAYMENT,
      to: 'PAYMENT_FAILED',
      note: reason,
      failureReason: reason,
      clearPaymentToken: true,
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
