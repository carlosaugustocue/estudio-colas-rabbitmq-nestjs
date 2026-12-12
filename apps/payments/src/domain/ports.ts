import type { MessageTrace } from '@bookstore/contracts';

export const PAYMENT_STATUSES = [
  'PENDING',
  'PROCESSING',
  'SUCCEEDED',
  'FAILED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface PaymentRecord {
  id: string;
  orderId: string;
  customerId: string;
  amountCents: number;
  currency: string;
  status: PaymentStatus;
  providerChargeId: string | null;
  failureCode: string | null;
  correlationId: string | null;
}

export interface NewPayment {
  orderId: string;
  customerId: string;
  amountCents: number;
  currency: string;
  correlationId: string | null;
}

export interface GatewayResult {
  eventId: string;
  paymentId: string;
  chargeId: string;
  succeeded: boolean;
  amountCents: number;
  failureCode: string | null;
}

/**
 * - applied: el pago pasó a su estado final.
 * - duplicate: ese webhook ya se había procesado.
 * - unknown: no existe el pago que nombra el webhook.
 * - amount-mismatch: el monto no coincide (se ignora y se alerta).
 * - already-final: el pago ya estaba aprobado o rechazado.
 */
export type GatewayResultOutcome =
  | { kind: 'applied'; payment: PaymentRecord }
  | { kind: 'duplicate' | 'unknown' | 'amount-mismatch' | 'already-final' };

export interface PaymentsRepository {
  /** Un pago por pedido: si ya existe (comando repetido), devuelve el existente. */
  findOrCreate(payment: NewPayment): Promise<PaymentRecord>;
  markProcessing(id: string, chargeId: string): Promise<void>;
  /** Solo desde PENDING. Devuelve el pago si cambió, null si no. */
  markFailed(id: string, failureCode: string): Promise<PaymentRecord | null>;
  /** En una transacción: inbox del evento de la pasarela + cambio de estado. */
  applyGatewayResult(result: GatewayResult): Promise<GatewayResultOutcome>;
}

export type ChargeAttempt =
  | { kind: 'accepted'; chargeId: string }
  /** La pasarela dijo que no (4xx): no tiene sentido reintentar. */
  | { kind: 'rejected'; code: string };

/** Se lanza cuando la pasarela no responde o falla (5xx, timeout): sí se puede reintentar. */
export class GatewayUnavailableError extends Error {
  constructor(detail: string) {
    super(`Pasarela no disponible: ${detail}`);
    this.name = 'GatewayUnavailableError';
  }
}

export interface PaymentGateway {
  /** La Idempotency-Key es el id del pago: reintentar nunca cobra dos veces. */
  createCharge(request: {
    paymentId: string;
    orderId: string;
    amountCents: number;
    currency: string;
    token: string;
  }): Promise<ChargeAttempt>;
}

export interface PaymentsEventsPublisher {
  publish(event: string, payload: object, trace: MessageTrace): Promise<void>;
}

export const PAYMENTS_PORTS = {
  REPOSITORY: Symbol('PaymentsRepository'),
  GATEWAY: Symbol('PaymentGateway'),
  EVENTS: Symbol('PaymentsEventsPublisher'),
} as const;
