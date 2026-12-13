import type { ResiliencePolicy } from '@nestjs/resilience';
import { verifyWebhookSignature } from '@bookstore/common';
import {
  GATEWAY_SIGNATURE_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  WEBHOOK_TOLERANCE_SECONDS,
  chargeSchema,
  refundSchema,
  webhookEventSchema,
  type CheckoutConfig,
  type CreateChargeRequest,
  type CreateRefundRequest,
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
  safeCode,
  type GatewayResponse,
} from './gateway-http.js';

export interface SimulatorConfig {
  baseUrl: string;
  apiKey: string;
  webhookSecret: string;
}

/** Adaptador del simulador de pasarela: solo para desarrollo y pruebas automáticas. */
export class SimulatorProvider implements PaymentProvider {
  readonly name = 'simulator' as const;

  constructor(
    private readonly config: SimulatorConfig,
    private readonly policy: ResiliencePolicy,
  ) {}

  async createCharge(request: ChargeRequest): Promise<ChargeResult> {
    if (!request.paymentMethod.token.startsWith('tok_')) {
      return { kind: 'rejected', code: 'invalid_token' };
    }
    const body: CreateChargeRequest = {
      amountCents: request.amountCents,
      currency: request.currency,
      token: request.paymentMethod.token,
      metadata: { paymentId: request.paymentId, orderId: request.orderId },
    };
    const response = await this.post('/v1/charges', body, request.paymentId);
    if (!isSuccess(response)) {
      return { kind: 'rejected', code: this.errorCode(response) };
    }
    const charge = this.parse(chargeSchema, response.body);
    return { kind: 'pending', chargeId: charge.id };
  }

  async getCharge(chargeId: string): Promise<ChargeLookup> {
    const response = await this.get(
      `/v1/charges/${encodeURIComponent(chargeId)}`,
    );
    if (response.status === 404) return { status: 'not-found' };
    const charge = this.parse(chargeSchema, response.body);
    switch (charge.status) {
      case 'succeeded':
        return { status: 'succeeded' };
      case 'failed':
        return {
          status: 'failed',
          failureCode: charge.failureCode ?? 'declined',
        };
      default:
        return { status: 'pending' };
    }
  }

  async refund(request: RefundRequest): Promise<RefundResult> {
    const body: CreateRefundRequest = {
      chargeId: request.chargeId,
      amountCents: request.amountCents,
    };
    const response = await this.post(
      '/v1/refunds',
      body,
      `refund-${request.paymentId}`,
    );
    if (!isSuccess(response)) {
      return { kind: 'failed', reason: this.errorCode(response) };
    }
    const refund = this.parse(refundSchema, response.body);
    return { kind: 'pending', refundId: refund.id };
  }

  async getRefund(refundId: string): Promise<RefundLookup> {
    const response = await this.get(
      `/v1/refunds/${encodeURIComponent(refundId)}`,
    );
    if (response.status === 404) return { status: 'not-found' };
    const refund = this.parse(refundSchema, response.body);
    return refund.status === 'failed'
      ? { status: 'failed', reason: 'refund_failed' }
      : { status: refund.status };
  }

  parseWebhook(webhook: IncomingWebhook): WebhookVerification {
    const check = verifyWebhookSignature(
      this.config.webhookSecret,
      webhook.headers[GATEWAY_SIGNATURE_HEADER],
      webhook.rawBody,
      webhook.nowSeconds,
      WEBHOOK_TOLERANCE_SECONDS,
    );
    if (check !== 'valid') return { kind: 'invalid', reason: check };

    const event = webhookEventSchema.safeParse(safeJson(webhook.rawBody));
    if (!event.success) return { kind: 'invalid', reason: 'formato' };
    const e = event.data;
    const notification: GatewayNotification =
      e.type === 'charge.succeeded' || e.type === 'charge.failed'
        ? {
            type: 'charge',
            eventId: e.id,
            paymentId: e.data.metadata.paymentId,
            chargeId: e.data.id,
            amountCents: e.data.amountCents,
            outcome: e.type === 'charge.succeeded' ? 'succeeded' : 'failed',
            failureCode: e.data.failureCode,
          }
        : {
            type: 'refund',
            eventId: e.id,
            paymentId: e.data.metadata.paymentId,
            refundId: e.data.id,
            outcome: e.type === 'refund.succeeded' ? 'succeeded' : 'failed',
            reason: e.type === 'refund.failed' ? 'refund_failed' : null,
          };
    return { kind: 'valid', notifications: [notification] };
  }

  async checkoutConfig(): Promise<CheckoutConfig> {
    return {
      provider: this.name,
      publicKey: null,
      tokenizationUrl: `${this.config.baseUrl}/v1/tokens`,
      currency: 'COP',
      acceptance: null,
    };
  }

  private post(
    path: string,
    body: object,
    idempotencyKey: string,
  ): Promise<GatewayResponse> {
    return callGateway(this.policy, {
      method: 'POST',
      url: `${this.config.baseUrl}${path}`,
      headers: {
        ...this.auth(),
        'content-type': 'application/json',
        [IDEMPOTENCY_KEY_HEADER]: idempotencyKey,
      },
      body: JSON.stringify(body),
    });
  }

  private get(path: string): Promise<GatewayResponse> {
    return callGateway(this.policy, {
      method: 'GET',
      url: `${this.config.baseUrl}${path}`,
      headers: this.auth(),
    });
  }

  private auth(): Record<string, string> {
    return { authorization: `Bearer ${this.config.apiKey}` };
  }

  private errorCode(response: GatewayResponse): string {
    return safeCode(pick(response.body, 'error'), `http_${response.status}`);
  }

  private parse<T>(
    schema: {
      safeParse(v: unknown): { success: true; data: T } | { success: false };
    },
    body: unknown,
  ): T {
    const result = schema.safeParse(body);
    if (!result.success) {
      throw new GatewayUnavailableError('respuesta con formato inesperado');
    }
    return result.data;
  }
}

export function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
