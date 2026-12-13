import type { MessageTrace, PaymentProviderName } from '@bookstore/contracts';

export const PAYMENT_STATUSES = [
  'PENDING',
  'PROCESSING',
  'SUCCEEDED',
  'FAILED',
  'REFUND_PENDING',
  'REFUNDED',
  /** La pasarela no pudo devolver el dinero: requiere intervención manual. */
  'REFUND_FAILED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** Código de fallo cuando nos rendimos porque la pasarela no respondía (no la pasarela). */
export const GATEWAY_UNAVAILABLE = 'gateway_unavailable';

export interface PaymentRecord {
  id: string;
  orderId: string;
  customerId: string;
  provider: PaymentProviderName;
  amountCents: number;
  currency: string;
  status: PaymentStatus;
  providerChargeId: string | null;
  failureCode: string | null;
  refundId: string | null;
  correlationId: string | null;
}

export interface NewPayment {
  orderId: string;
  customerId: string;
  provider: PaymentProviderName;
  amountCents: number;
  currency: string;
  correlationId: string | null;
}

export interface ChargeOutcome {
  eventId: string;
  paymentId: string;
  chargeId: string;
  amountCents: number;
  succeeded: boolean;
  failureCode: string | null;
}

export interface RefundOutcome {
  eventId: string;
  paymentId: string;
  succeeded: boolean;
  reason: string | null;
}

/**
 * - applied: el pago cambió de estado (se anuncia).
 * - duplicate: esa notificación ya se había procesado.
 * - unknown: no existe el pago que nombra.
 * - amount-mismatch: el monto no coincide (se ignora y se alerta).
 * - already-final: el pago ya estaba en un estado que esto no cambia.
 */
export type ResultOutcome =
  | { kind: 'applied'; payment: PaymentRecord }
  | { kind: 'duplicate' | 'unknown' | 'amount-mismatch' | 'already-final' };

export interface PaymentsRepository {
  /** Un pago por pedido: si ya existe (comando repetido), devuelve el existente. */
  findOrCreate(payment: NewPayment): Promise<PaymentRecord>;
  findByOrder(orderId: string): Promise<PaymentRecord | null>;
  markProcessing(id: string, chargeId: string | null): Promise<void>;
  /** Solo desde PENDING. Devuelve el pago si cambió, null si no. */
  markFailed(id: string, failureCode: string): Promise<PaymentRecord | null>;
  /**
   * En una transacción: inbox de la notificación + cambio de estado. Acepta
   * PENDING/PROCESSING → SUCCEEDED/FAILED y también FAILED(gateway_unavailable)
   * → SUCCEEDED: si nos rendimos pero la pasarela sí cobró, manda la pasarela.
   */
  applyChargeOutcome(outcome: ChargeOutcome): Promise<ResultOutcome>;

  /** SUCCEEDED → REFUND_PENDING. Devuelve el pago si lo tomó, null si otro ya lo hizo. */
  claimRefund(id: string): Promise<PaymentRecord | null>;
  /** REFUND_PENDING → SUCCEEDED: la pasarela no respondió y se reintentará. */
  releaseRefundClaim(id: string): Promise<void>;
  setRefundId(id: string, refundId: string): Promise<void>;
  /** REFUND_PENDING → REFUNDED/REFUND_FAILED, con inbox. */
  applyRefundOutcome(outcome: RefundOutcome): Promise<ResultOutcome>;

  /** Pagos esperando a la pasarela desde antes de `olderThan`: para conciliar. */
  findStale(olderThan: Date, limit: number): Promise<PaymentRecord[]>;
  /** Borra el registro de mensajes procesados más viejo que `olderThan`. */
  purgeInbox(olderThan: Date): Promise<number>;
}

export interface PaymentsEventsPublisher {
  publish(event: string, payload: object, trace: MessageTrace): Promise<void>;
}

export const PAYMENTS_PORTS = {
  REPOSITORY: Symbol('PaymentsRepository'),
  PROVIDERS: Symbol('PaymentProviderRegistry'),
  EVENTS: Symbol('PaymentsEventsPublisher'),
} as const;
