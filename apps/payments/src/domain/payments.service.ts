import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  PAYMENT_EVENTS,
  type ChargePaymentCommand,
  type CheckoutConfig,
  type MessageMetadata,
  type MessageTrace,
  type PaymentFailedPayload,
  type PaymentRefundFailedPayload,
  type PaymentRefundedPayload,
  type PaymentSucceededPayload,
  type RefundPaymentCommand,
} from '@bookstore/contracts';
import { UNIT_OF_WORK, type UnitOfWork } from '@bookstore/common';
import { traceFrom, type Delivery } from '@bookstore/messaging';
import {
  GatewayUnavailableError,
  type GatewayNotification,
  type PaymentProvider,
  type PaymentProviderRegistry,
} from './payment-provider.js';
import {
  GATEWAY_UNAVAILABLE,
  PAYMENTS_PORTS,
  type PaymentRecord,
  type PaymentsEventsPublisher,
  type PaymentsRepository,
  type ResultOutcome,
} from './ports.js';

/**
 * Sistema de pagos independiente: no sabe qué es un libro ni un carrito, ni
 * qué pasarela hay detrás. Recibe "cobra X por el pedido Y" o "devuelve el
 * dinero del pedido Y", habla con la pasarela y anuncia el resultado.
 * Su regla de oro: nunca cobrar (ni devolver) dos veces.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @Inject(PAYMENTS_PORTS.REPOSITORY)
    private readonly payments: PaymentsRepository,
    @Inject(PAYMENTS_PORTS.PROVIDERS)
    private readonly providers: PaymentProviderRegistry,
    @Inject(PAYMENTS_PORTS.EVENTS)
    private readonly events: PaymentsEventsPublisher,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  checkoutConfig(): Promise<CheckoutConfig> {
    return this.providers.active.checkoutConfig();
  }

  /**
   * Comando payment.charge. Seguro de repetir: un pago por pedido, y la
   * pasarela recibe siempre el mismo id de pago. Si la pasarela no responde
   * se lanza el error y el mensaje se reintenta con espera; en el último
   * intento se da por fallido (si de verdad cobró, el webhook lo corregirá).
   */
  async charge(
    command: ChargePaymentCommand,
    meta: MessageMetadata,
    delivery: Delivery,
  ): Promise<string> {
    const payment = await this.payments.findOrCreate({
      orderId: command.orderId,
      customerId: command.customerId,
      provider: this.providers.active.name,
      amountCents: command.amountCents,
      currency: command.currency,
      correlationId: meta.correlationId,
    });
    if (payment.status !== 'PENDING') {
      return 'duplicate';
    }
    const provider = this.providerOf(payment);

    let result;
    try {
      result = await provider.createCharge({
        paymentId: payment.id,
        orderId: payment.orderId,
        amountCents: payment.amountCents,
        currency: payment.currency,
        customerEmail: command.customerEmail,
        paymentMethod: command.paymentMethod,
      });
    } catch (error: unknown) {
      if (error instanceof GatewayUnavailableError && delivery.isFinalAttempt) {
        await this.fail(payment, GATEWAY_UNAVAILABLE, traceFrom(meta));
        return 'gave-up';
      }
      throw error;
    }

    switch (result.kind) {
      case 'pending':
        await this.payments.markProcessing(payment.id, result.chargeId);
        return 'sent-to-gateway';
      case 'rejected':
        await this.fail(payment, result.code, traceFrom(meta));
        return 'rejected-by-gateway';
      case 'settled':
        await this.payments.markProcessing(payment.id, result.chargeId);
        await this.onNotification({
          type: 'charge',
          eventId: `sync:${result.chargeId}`,
          paymentId: payment.id,
          chargeId: result.chargeId,
          amountCents: payment.amountCents,
          outcome: result.succeeded ? 'succeeded' : 'failed',
          failureCode: result.failureCode,
        });
        return result.succeeded ? 'charged' : 'declined';
    }
  }

  /**
   * Comando payment.refund. Solo se devuelve un pago aprobado; reclamarlo
   * (SUCCEEDED → REFUND_PENDING) es atómico, así que dos comandos iguales
   * no generan dos devoluciones.
   */
  async refund(
    command: RefundPaymentCommand,
    meta: MessageMetadata,
    delivery: Delivery,
  ): Promise<string> {
    const existing = await this.payments.findByOrder(command.orderId);
    if (!existing) {
      return 'no-payment';
    }
    if (existing.status !== 'SUCCEEDED') {
      return `nothing-to-refund:${existing.status}`;
    }
    const payment = await this.payments.claimRefund(existing.id);
    if (!payment?.providerChargeId) {
      return 'duplicate';
    }

    let result;
    try {
      result = await this.providerOf(payment).refund({
        paymentId: payment.id,
        orderId: payment.orderId,
        chargeId: payment.providerChargeId,
        amountCents: payment.amountCents,
      });
    } catch (error: unknown) {
      if (
        !(error instanceof GatewayUnavailableError) ||
        !delivery.isFinalAttempt
      ) {
        await this.payments.releaseRefundClaim(payment.id);
        throw error;
      }
      result = { kind: 'failed' as const, reason: GATEWAY_UNAVAILABLE };
    }

    const eventId = `refund:${payment.id}`;
    switch (result.kind) {
      case 'pending':
        await this.payments.setRefundId(payment.id, result.refundId);
        return 'refund-requested';
      case 'succeeded':
        await this.payments.setRefundId(payment.id, result.refundId);
        await this.onNotification({
          type: 'refund',
          eventId,
          paymentId: payment.id,
          refundId: result.refundId,
          outcome: 'succeeded',
          reason: null,
        });
        return 'refunded';
      case 'failed':
        await this.onNotification({
          type: 'refund',
          eventId,
          paymentId: payment.id,
          refundId: '',
          outcome: 'failed',
          reason: result.reason,
        });
        this.logger.error({
          msg: 'La pasarela no pudo devolver el dinero: revisar a mano',
          orderId: command.orderId,
          reason: result.reason,
          correlationId: meta.correlationId,
        });
        return 'refund-failed';
    }
  }

  /**
   * Resultado de un cobro o una devolución, venga de un webhook, de la
   * respuesta directa o de la conciliación. El estado del pago y su evento se
   * guardan juntos; la pasarela nunca se llama dentro de la transacción.
   */
  onNotification(n: GatewayNotification): Promise<ResultOutcome['kind']> {
    return this.unitOfWork.run(() => this.applyNotification(n));
  }

  private async applyNotification(
    n: GatewayNotification,
  ): Promise<ResultOutcome['kind']> {
    const outcome =
      n.type === 'charge'
        ? await this.payments.applyChargeOutcome({
            eventId: n.eventId,
            paymentId: n.paymentId,
            chargeId: n.chargeId,
            amountCents: n.amountCents,
            succeeded: n.outcome === 'succeeded',
            failureCode: n.failureCode,
          })
        : await this.payments.applyRefundOutcome({
            eventId: n.eventId,
            paymentId: n.paymentId,
            succeeded: n.outcome === 'succeeded',
            reason: n.reason,
          });

    if (outcome.kind === 'amount-mismatch') {
      this.logger.error({
        msg: 'El monto notificado no coincide con el pago; se ignora',
        eventId: n.eventId,
        paymentId: n.paymentId,
      });
    }
    if (outcome.kind === 'applied') {
      await this.announce(outcome.payment, n.eventId);
    }
    return outcome.kind;
  }

  private async announce(
    payment: PaymentRecord,
    causationId: string,
  ): Promise<void> {
    const trace: MessageTrace = {
      correlationId: payment.correlationId ?? undefined,
      causationId,
    };
    const ref = { paymentId: payment.id, orderId: payment.orderId };
    switch (payment.status) {
      case 'SUCCEEDED': {
        const payload: PaymentSucceededPayload = {
          ...ref,
          amountCents: payment.amountCents,
          currency: payment.currency,
        };
        return this.events.publish(PAYMENT_EVENTS.SUCCEEDED, payload, trace);
      }
      case 'FAILED': {
        const payload: PaymentFailedPayload = {
          ...ref,
          reason: payment.failureCode ?? 'unknown',
        };
        return this.events.publish(PAYMENT_EVENTS.FAILED, payload, trace);
      }
      case 'REFUNDED': {
        const payload: PaymentRefundedPayload = {
          ...ref,
          amountCents: payment.amountCents,
        };
        return this.events.publish(PAYMENT_EVENTS.REFUNDED, payload, trace);
      }
      case 'REFUND_FAILED': {
        const payload: PaymentRefundFailedPayload = {
          ...ref,
          reason: payment.failureCode ?? 'unknown',
        };
        return this.events.publish(
          PAYMENT_EVENTS.REFUND_FAILED,
          payload,
          trace,
        );
      }
      default:
        return undefined;
    }
  }

  private async fail(
    payment: PaymentRecord,
    code: string,
    trace: MessageTrace,
  ): Promise<void> {
    await this.unitOfWork.run(async () => {
      const failed = await this.payments.markFailed(payment.id, code);
      if (failed) {
        await this.announce(failed, trace.causationId ?? `fail:${payment.id}`);
      }
    });
  }

  /** Cada pago se atiende con la pasarela con la que se creó, aunque luego cambie PAYMENT_PROVIDER. */
  private providerOf(payment: PaymentRecord): PaymentProvider {
    const provider = this.providers.get(payment.provider);
    if (!provider) {
      throw new Error(
        `La pasarela ${payment.provider} del pago ${payment.id} ya no está configurada`,
      );
    }
    return provider;
  }
}
