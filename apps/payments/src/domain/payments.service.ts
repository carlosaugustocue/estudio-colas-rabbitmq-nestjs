import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  PAYMENT_EVENTS,
  type ChargePaymentCommand,
  type MessageMetadata,
  type PaymentFailedPayload,
  type PaymentSucceededPayload,
  type WebhookEvent,
} from '@bookstore/contracts';
import { traceFrom } from '@bookstore/messaging';
import {
  PAYMENTS_PORTS,
  type GatewayResultOutcome,
  type PaymentGateway,
  type PaymentRecord,
  type PaymentsEventsPublisher,
  type PaymentsRepository,
} from './ports.js';

/**
 * Sistema de pagos independiente: no sabe qué es un libro ni un carrito.
 * Recibe "cobra X por el pedido Y", habla con la pasarela externa y anuncia
 * el resultado. Su regla de oro: nunca cobrar dos veces.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @Inject(PAYMENTS_PORTS.REPOSITORY)
    private readonly payments: PaymentsRepository,
    @Inject(PAYMENTS_PORTS.GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(PAYMENTS_PORTS.EVENTS)
    private readonly events: PaymentsEventsPublisher,
  ) {}

  /**
   * Comando payment.charge. Es seguro procesarlo varias veces: hay un pago
   * por pedido, y a la pasarela se le manda siempre la misma Idempotency-Key.
   * Si la pasarela no responde, se lanza el error y el mensaje se reintenta.
   */
  async charge(
    command: ChargePaymentCommand,
    meta: MessageMetadata,
  ): Promise<string> {
    const payment = await this.payments.findOrCreate({
      orderId: command.orderId,
      customerId: command.customerId,
      amountCents: command.amountCents,
      currency: command.currency,
      correlationId: meta.correlationId,
    });
    if (payment.status !== 'PENDING') {
      return 'duplicate';
    }

    const attempt = await this.gateway.createCharge({
      paymentId: payment.id,
      orderId: payment.orderId,
      amountCents: payment.amountCents,
      currency: payment.currency,
      token: command.paymentToken,
    });

    if (attempt.kind === 'accepted') {
      await this.payments.markProcessing(payment.id, attempt.chargeId);
      return 'sent-to-gateway';
    }
    const failed = await this.payments.markFailed(payment.id, attempt.code);
    if (failed) {
      await this.publishFailed(
        failed,
        attempt.code,
        traceFrom(meta).causationId,
      );
    }
    return 'rejected-by-gateway';
  }

  /** Webhook ya verificado (firma HMAC válida) con el resultado del cobro. */
  async onGatewayEvent(
    event: WebhookEvent,
  ): Promise<GatewayResultOutcome['kind']> {
    const outcome = await this.payments.applyGatewayResult({
      eventId: event.id,
      paymentId: event.data.metadata.paymentId,
      chargeId: event.data.id,
      succeeded: event.type === 'charge.succeeded',
      amountCents: event.data.amountCents,
      failureCode: event.data.failureCode,
    });

    if (outcome.kind === 'amount-mismatch') {
      this.logger.error({
        msg: 'El monto del webhook no coincide con el pago; se ignora',
        eventId: event.id,
        paymentId: event.data.metadata.paymentId,
      });
    }
    if (outcome.kind !== 'applied') {
      return outcome.kind;
    }

    const { payment } = outcome;
    if (payment.status === 'SUCCEEDED') {
      const payload: PaymentSucceededPayload = {
        paymentId: payment.id,
        orderId: payment.orderId,
        amountCents: payment.amountCents,
        currency: payment.currency,
      };
      await this.events.publish(PAYMENT_EVENTS.SUCCEEDED, payload, {
        correlationId: payment.correlationId ?? undefined,
        causationId: event.id,
      });
    } else {
      await this.publishFailed(
        payment,
        payment.failureCode ?? 'unknown',
        event.id,
      );
    }
    return 'applied';
  }

  private async publishFailed(
    payment: PaymentRecord,
    reason: string,
    causationId: string | undefined,
  ): Promise<void> {
    const payload: PaymentFailedPayload = {
      paymentId: payment.id,
      orderId: payment.orderId,
      reason,
    };
    await this.events.publish(PAYMENT_EVENTS.FAILED, payload, {
      correlationId: payment.correlationId ?? undefined,
      causationId,
    });
  }
}
