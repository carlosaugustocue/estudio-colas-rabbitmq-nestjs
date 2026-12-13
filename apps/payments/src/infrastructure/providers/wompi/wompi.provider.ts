import type { ResiliencePolicy } from '@nestjs/resilience';
import { z } from 'zod';
import type { CheckoutConfig } from '@bookstore/contracts';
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
} from '../../../domain/payment-provider.js';
import {
  callGateway,
  isSuccess,
  pick,
  safeCode,
  type GatewayResponse,
} from '../gateway-http.js';
import { safeJson } from '../simulator.provider.js';
import {
  eventChecksum,
  integritySignature,
  sameHex,
} from './wompi-signatures.js';

export interface WompiConfig {
  /** https://sandbox.wompi.co/v1 o https://production.wompi.co/v1 */
  baseUrl: string;
  publicKey: string;
  privateKey: string;
  eventsSecret: string;
  integritySecret: string;
}

const transactionSchema = z.object({
  id: z.string().min(1),
  status: z.enum(['PENDING', 'APPROVED', 'DECLINED', 'VOIDED', 'ERROR']),
  reference: z.string(),
  amount_in_cents: z.number().int(),
  status_message: z.string().nullish(),
});
type WompiTransaction = z.infer<typeof transactionSchema>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Sufijo del id de devolución: en Wompi devolver es anular (void) la misma transacción. */
const VOID_SUFFIX = ':void';

/**
 * Adaptador de Wompi (Colombia). Diferencias con las otras pasarelas que
 * este adaptador absorbe:
 * - La idempotencia es la referencia: usamos el id del pago y Wompi rechaza
 *   (422) una referencia repetida, así que un reintento nunca cobra dos veces.
 * - El cliente debe aceptar los términos y el tratamiento de datos: sus
 *   tokens de aceptación viajan con el cobro.
 * - El resultado siempre llega después, por el evento `transaction.updated`.
 * - No hay reembolsos por API: se anula la transacción (void).
 */
export class WompiProvider implements PaymentProvider {
  readonly name = 'wompi' as const;

  constructor(
    private readonly config: WompiConfig,
    private readonly policy: ResiliencePolicy,
  ) {}

  async createCharge(request: ChargeRequest): Promise<ChargeResult> {
    const { token, acceptanceToken, personalDataAuthToken } =
      request.paymentMethod;
    if (!token.startsWith('tok_')) {
      return { kind: 'rejected', code: 'invalid_token' };
    }
    if (!acceptanceToken || !personalDataAuthToken) {
      return { kind: 'rejected', code: 'acceptance_required' };
    }
    const reference = request.paymentId;
    const response = await this.call('POST', '/transactions', {
      amount_in_cents: request.amountCents,
      currency: request.currency,
      customer_email: request.customerEmail,
      reference,
      signature: integritySignature(
        reference,
        request.amountCents,
        request.currency,
        this.config.integritySecret,
      ),
      payment_method: { type: 'CARD', token, installments: 1 },
      acceptance_token: acceptanceToken,
      accept_personal_auth: personalDataAuthToken,
    });

    if (isSuccess(response)) {
      return { kind: 'pending', chargeId: this.transaction(response).id };
    }
    if (isReferenceTaken(response)) {
      // Un intento anterior sí llegó: el resultado llegará por evento con esta referencia.
      return { kind: 'pending', chargeId: null };
    }
    return { kind: 'rejected', code: errorType(response) };
  }

  async getCharge(chargeId: string): Promise<ChargeLookup> {
    const response = await this.call(
      'GET',
      `/transactions/${encodeURIComponent(chargeId)}`,
    );
    if (response.status === 404) return { status: 'not-found' };
    const tx = this.transaction(response);
    switch (tx.status) {
      case 'APPROVED':
        return { status: 'succeeded' };
      case 'DECLINED':
      case 'ERROR':
        return { status: 'failed', failureCode: tx.status.toLowerCase() };
      case 'VOIDED':
        return { status: 'refunded' };
      default:
        return { status: 'pending' };
    }
  }

  async refund(request: RefundRequest): Promise<RefundResult> {
    const response = await this.call(
      'POST',
      `/transactions/${encodeURIComponent(request.chargeId)}/void`,
    );
    if (!isSuccess(response)) {
      // Wompi solo anula en ciertos estados (p. ej. antes del cierre): lo demás es manual.
      return { kind: 'failed', reason: `void_${errorType(response)}` };
    }
    return { kind: 'pending', refundId: `${request.chargeId}${VOID_SUFFIX}` };
  }

  async getRefund(refundId: string): Promise<RefundLookup> {
    if (!refundId.endsWith(VOID_SUFFIX)) return { status: 'not-found' };
    const charge = await this.getCharge(refundId.slice(0, -VOID_SUFFIX.length));
    switch (charge.status) {
      case 'refunded':
        return { status: 'succeeded' };
      case 'not-found':
        return { status: 'not-found' };
      default:
        return { status: 'pending' };
    }
  }

  parseWebhook(webhook: IncomingWebhook): WebhookVerification {
    const event = safeJson(webhook.rawBody);
    const checksum = eventChecksum(event, this.config.eventsSecret);
    if (!checksum) return { kind: 'invalid', reason: 'malformed' };
    const header = webhook.headers['x-event-checksum'];
    if (
      !sameHex(checksum.expected, checksum.received) ||
      (header !== undefined && !sameHex(checksum.expected, header))
    ) {
      return { kind: 'invalid', reason: 'mismatch' };
    }
    // Sin tolerancia de tiempo: Wompi reintenta hasta 24 h después con el
    // mismo evento. Los repetidos los frena el inbox (mismo eventId).
    if (pick(event, 'event') !== 'transaction.updated') {
      return { kind: 'valid', notifications: [] };
    }
    const tx = transactionSchema.safeParse(pick(event, 'data', 'transaction'));
    if (!tx.success || !UUID.test(tx.data.reference)) {
      // Firmado pero no es un pago nuestro (otra integración del comercio): se ignora.
      return { kind: 'valid', notifications: [] };
    }
    const notification = toNotification(tx.data);
    return { kind: 'valid', notifications: notification ? [notification] : [] };
  }

  async checkoutConfig(): Promise<CheckoutConfig> {
    const response = await callGateway(this.policy, {
      method: 'GET',
      url: `${this.config.baseUrl}/merchants/info`,
      headers: { 'x-merchant-public-key': this.config.publicKey },
    });
    const acceptance = pick(response.body, 'data', 'presigned_acceptance');
    const personal = pick(
      response.body,
      'data',
      'presigned_personal_data_auth',
    );
    const doc = z.object({
      acceptance_token: z.string().min(20),
      permalink: z.url(),
    });
    const a = doc.safeParse(acceptance);
    const p = doc.safeParse(personal);
    if (!isSuccess(response) || !a.success || !p.success) {
      throw new GatewayUnavailableError(
        'no se obtuvieron los términos de Wompi',
      );
    }
    return {
      provider: this.name,
      publicKey: this.config.publicKey,
      tokenizationUrl: `${this.config.baseUrl}/tokens/cards`,
      currency: 'COP',
      acceptance: {
        endUserPolicy: {
          token: a.data.acceptance_token,
          permalink: a.data.permalink,
        },
        personalDataAuth: {
          token: p.data.acceptance_token,
          permalink: p.data.permalink,
        },
      },
    };
  }

  private call(
    method: 'GET' | 'POST',
    path: string,
    body?: object,
  ): Promise<GatewayResponse> {
    return callGateway(this.policy, {
      method,
      url: `${this.config.baseUrl}${path}`,
      headers: {
        authorization: `Bearer ${this.config.privateKey}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  private transaction(response: GatewayResponse): WompiTransaction {
    const tx = transactionSchema.safeParse(pick(response.body, 'data'));
    if (!tx.success) {
      throw new GatewayUnavailableError('respuesta con formato inesperado');
    }
    return tx.data;
  }
}

function toNotification(tx: WompiTransaction): GatewayNotification | null {
  const base = {
    paymentId: tx.reference,
    eventId: `wompi:${tx.id}:${tx.status}`,
  };
  switch (tx.status) {
    case 'APPROVED':
    case 'DECLINED':
    case 'ERROR':
      return {
        ...base,
        type: 'charge',
        chargeId: tx.id,
        amountCents: tx.amount_in_cents,
        outcome: tx.status === 'APPROVED' ? 'succeeded' : 'failed',
        failureCode: tx.status === 'APPROVED' ? null : tx.status.toLowerCase(),
      };
    case 'VOIDED':
      return {
        ...base,
        type: 'refund',
        refundId: `${tx.id}${VOID_SUFFIX}`,
        outcome: 'succeeded',
        reason: null,
      };
    default:
      return null;
  }
}

function errorType(response: GatewayResponse): string {
  return safeCode(
    pick(response.body, 'error', 'type'),
    `http_${response.status}`,
  );
}

function isReferenceTaken(response: GatewayResponse): boolean {
  const messages = pick(response.body, 'error', 'messages', 'reference');
  return (
    response.status === 422 && Array.isArray(messages) && messages.length > 0
  );
}

export { toNotification as wompiNotification };
