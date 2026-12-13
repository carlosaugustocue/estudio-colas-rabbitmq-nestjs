import type { ResiliencePolicy } from '@nestjs/resilience';
import { verifyWebhookSignature } from '@bookstore/common';
import {
  WEBHOOK_TOLERANCE_SECONDS,
  type CheckoutConfig,
} from '@bookstore/contracts';
import {
  GatewayUnavailableError,
  type ChargeLookup,
  type ChargeRequest,
  type ChargeResult,
  type GatewayNotification,
  type IncomingWebhook,
  type PaymentProvider,
  type RefundLookup,
  type RefundRequest,
  type RefundResult,
  type WebhookVerification,
} from '../../domain/payment-provider.js';
import {
  callGateway,
  isSuccess,
  pick,
  pickString,
  safeCode,
  type GatewayResponse,
} from './gateway-http.js';
import { safeJson } from './simulator.provider.js';

export interface StripeConfig {
  /** https://api.stripe.com (se puede cambiar para pruebas). */
  apiUrl: string;
  secretKey: string;
  publishableKey: string;
  webhookSecret: string;
}

export const STRIPE_SIGNATURE_HEADER = 'stripe-signature';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Adaptador de Stripe. A diferencia de Wompi, confirma el cobro en la misma
 * llamada y responde ya con el resultado; el webhook que llega después lo
 * descarta el dominio (el pago ya está en un estado final).
 * - Idempotency-Key = id del pago: un reintento devuelve el mismo PaymentIntent.
 * - Tarjetas que exigen 3-D Secure se rechazan (error_on_requires_action):
 *   esta API no tiene una pantalla para completar la verificación.
 * Nota: Stripe no abre cuentas de comercio en Colombia; sirve para aprender
 * o para vender desde una empresa en un país soportado.
 */
export class StripeProvider implements PaymentProvider {
  readonly name = 'stripe' as const;

  constructor(
    private readonly config: StripeConfig,
    private readonly policy: ResiliencePolicy,
  ) {}

  async createCharge(request: ChargeRequest): Promise<ChargeResult> {
    if (!request.paymentMethod.token.startsWith('pm_')) {
      return { kind: 'rejected', code: 'invalid_token' };
    }
    const response = await this.post(
      '/v1/payment_intents',
      {
        amount: String(request.amountCents),
        currency: request.currency.toLowerCase(),
        payment_method: request.paymentMethod.token,
        'payment_method_types[0]': 'card',
        confirm: 'true',
        error_on_requires_action: 'true',
        'metadata[payment_id]': request.paymentId,
        'metadata[order_id]': request.orderId,
      },
      `charge-${request.paymentId}`,
    );

    if (isSuccess(response)) {
      const id = pickString(response.body, 'id');
      if (!id) throw new GatewayUnavailableError('respuesta sin id');
      switch (pickString(response.body, 'status')) {
        case 'succeeded':
          return {
            kind: 'settled',
            chargeId: id,
            succeeded: true,
            failureCode: null,
          };
        case 'processing':
          return { kind: 'pending', chargeId: id };
        default:
          return {
            kind: 'settled',
            chargeId: id,
            succeeded: false,
            failureCode: failureOf(pick(response.body, 'last_payment_error')),
          };
      }
    }
    // Tarjeta rechazada (402): Stripe devuelve el PaymentIntent dentro del error.
    const intentId = pickString(response.body, 'error', 'payment_intent', 'id');
    if (intentId) {
      return {
        kind: 'settled',
        chargeId: intentId,
        succeeded: false,
        failureCode: failureOf(pick(response.body, 'error')),
      };
    }
    return {
      kind: 'rejected',
      code: failureOf(pick(response.body, 'error'), response.status),
    };
  }

  async getCharge(chargeId: string): Promise<ChargeLookup> {
    const response = await this.get(
      `/v1/payment_intents/${encodeURIComponent(chargeId)}`,
    );
    if (response.status === 404) return { status: 'not-found' };
    switch (pickString(response.body, 'status')) {
      case 'succeeded':
        return { status: 'succeeded' };
      case 'canceled':
      case 'requires_payment_method':
        return {
          status: 'failed',
          failureCode: failureOf(pick(response.body, 'last_payment_error')),
        };
      default:
        return { status: 'pending' };
    }
  }

  async refund(request: RefundRequest): Promise<RefundResult> {
    const response = await this.post(
      '/v1/refunds',
      {
        payment_intent: request.chargeId,
        amount: String(request.amountCents),
        'metadata[payment_id]': request.paymentId,
        'metadata[order_id]': request.orderId,
      },
      `refund-${request.paymentId}`,
    );
    if (!isSuccess(response)) {
      const code = failureOf(pick(response.body, 'error'), response.status);
      return code === 'charge_already_refunded'
        ? { kind: 'succeeded', refundId: `already:${request.chargeId}` }
        : { kind: 'failed', reason: code };
    }
    return refundResult(response.body);
  }

  async getRefund(refundId: string): Promise<RefundLookup> {
    if (refundId.startsWith('already:')) return { status: 'succeeded' };
    const response = await this.get(
      `/v1/refunds/${encodeURIComponent(refundId)}`,
    );
    if (response.status === 404) return { status: 'not-found' };
    const result = refundResult(response.body);
    return result.kind === 'failed'
      ? { status: 'failed', reason: result.reason }
      : { status: result.kind };
  }

  parseWebhook(webhook: IncomingWebhook): WebhookVerification {
    const check = verifyWebhookSignature(
      this.config.webhookSecret,
      webhook.headers[STRIPE_SIGNATURE_HEADER],
      webhook.rawBody,
      webhook.nowSeconds,
      WEBHOOK_TOLERANCE_SECONDS,
    );
    if (check !== 'valid') return { kind: 'invalid', reason: check };
    const event = safeJson(webhook.rawBody);
    const notification = toNotification(event);
    return { kind: 'valid', notifications: notification ? [notification] : [] };
  }

  async checkoutConfig(): Promise<CheckoutConfig> {
    return {
      provider: this.name,
      publicKey: this.config.publishableKey,
      // El navegador crea el PaymentMethod (pm_…) con Stripe.js y la llave pública.
      tokenizationUrl: null,
      currency: 'COP',
      acceptance: null,
    };
  }

  private post(
    path: string,
    form: Record<string, string>,
    idempotencyKey: string,
  ): Promise<GatewayResponse> {
    return callGateway(this.policy, {
      method: 'POST',
      url: `${this.config.apiUrl}${path}`,
      headers: {
        ...this.auth(),
        'content-type': 'application/x-www-form-urlencoded',
        'idempotency-key': idempotencyKey,
      },
      body: new URLSearchParams(form).toString(),
    });
  }

  private get(path: string): Promise<GatewayResponse> {
    return callGateway(this.policy, {
      method: 'GET',
      url: `${this.config.apiUrl}${path}`,
      headers: this.auth(),
    });
  }

  private auth(): Record<string, string> {
    return { authorization: `Bearer ${this.config.secretKey}` };
  }
}

function failureOf(error: unknown, status?: number): string {
  return safeCode(
    pick(error, 'decline_code') ?? pick(error, 'code'),
    status ? `http_${status}` : 'declined',
  );
}

function refundResult(body: unknown): RefundResult {
  const id = pickString(body, 'id');
  if (!id) throw new GatewayUnavailableError('respuesta sin id');
  switch (pickString(body, 'status')) {
    case 'succeeded':
      return { kind: 'succeeded', refundId: id };
    case 'failed':
    case 'canceled':
      return {
        kind: 'failed',
        reason: safeCode(pick(body, 'failure_reason'), 'refund_failed'),
      };
    default:
      return { kind: 'pending', refundId: id };
  }
}

/** Traduce los eventos de Stripe que nos importan. Los demás se ignoran. */
export function toNotification(event: unknown): GatewayNotification | null {
  const eventId = pickString(event, 'id');
  const type = pickString(event, 'type');
  const object = pick(event, 'data', 'object');
  const paymentId = pickString(object, 'metadata', 'payment_id');
  const objectId = pickString(object, 'id');
  if (!eventId || !type || !objectId || !paymentId || !UUID.test(paymentId)) {
    return null;
  }
  if (
    type === 'payment_intent.succeeded' ||
    type === 'payment_intent.payment_failed'
  ) {
    const amount = pick(object, 'amount');
    if (typeof amount !== 'number') return null;
    const succeeded = type === 'payment_intent.succeeded';
    return {
      type: 'charge',
      eventId,
      paymentId,
      chargeId: objectId,
      amountCents: amount,
      outcome: succeeded ? 'succeeded' : 'failed',
      failureCode: succeeded
        ? null
        : failureOf(pick(object, 'last_payment_error')),
    };
  }
  if (
    type === 'refund.created' ||
    type === 'refund.updated' ||
    type === 'refund.failed'
  ) {
    const result = refundResult(object);
    if (result.kind === 'pending') return null;
    return {
      type: 'refund',
      eventId,
      paymentId,
      refundId: objectId,
      outcome: result.kind,
      reason: result.kind === 'failed' ? result.reason : null,
    };
  }
  return null;
}
