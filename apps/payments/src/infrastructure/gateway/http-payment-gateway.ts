import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IDEMPOTENCY_KEY_HEADER,
  chargeSchema,
  type CreateChargeRequest,
} from '@bookstore/contracts';
import {
  GatewayUnavailableError,
  type ChargeAttempt,
  type PaymentGateway,
} from '../../domain/ports.js';

/** Si la pasarela no contesta en este tiempo, se trata como caída (y se reintenta). */
const REQUEST_TIMEOUT_MS = 10_000;

const errorCodeOf = (body: unknown, status: number): string => {
  const code = (body as { error?: unknown } | null)?.error;
  return typeof code === 'string' && /^[a-z_]{1,50}$/.test(code)
    ? code
    : `http_${status}`;
};

/** Cliente HTTP de la pasarela externa. */
@Injectable()
export class HttpPaymentGateway implements PaymentGateway {
  constructor(private readonly config: ConfigService) {}

  async createCharge(request: {
    paymentId: string;
    orderId: string;
    amountCents: number;
    currency: string;
    token: string;
  }): Promise<ChargeAttempt> {
    const body: CreateChargeRequest = {
      amountCents: request.amountCents,
      currency: request.currency,
      token: request.token,
      metadata: { paymentId: request.paymentId, orderId: request.orderId },
    };

    let response: Response;
    try {
      response = await fetch(
        `${this.config.getOrThrow<string>('PAYMENT_GATEWAY_URL')}/v1/charges`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.config.getOrThrow<string>('PAYMENT_GATEWAY_API_KEY')}`,
            [IDEMPOTENCY_KEY_HEADER]: request.paymentId,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.name : 'error de red';
      throw new GatewayUnavailableError(detail);
    }

    const payload: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const charge = chargeSchema.safeParse(payload);
      if (!charge.success) {
        throw new GatewayUnavailableError('respuesta con formato inesperado');
      }
      return { kind: 'accepted', chargeId: charge.data.id };
    }
    // 4xx: la pasarela rechazó la petición (token inválido, etc.). Reintentar no cambia nada.
    if (response.status >= 400 && response.status < 500) {
      return { kind: 'rejected', code: errorCodeOf(payload, response.status) };
    }
    throw new GatewayUnavailableError(`HTTP ${response.status}`);
  }
}
