import type {
  CheckoutConfig,
  PaymentMethod,
  PaymentProviderName,
} from '@bookstore/contracts';

/**
 * Patrón Strategy + Adapter: todo lo que payments necesita de una pasarela.
 * Cada pasarela (simulador, Wompi, Stripe) tiene un adaptador que traduce
 * estas operaciones a su API y sus webhooks a `GatewayNotification`. El
 * dominio nunca sabe con cuál está hablando.
 */
export interface PaymentProvider {
  readonly name: PaymentProviderName;

  /**
   * Cobra. Reintentar con el mismo `paymentId` nunca cobra dos veces (cada
   * adaptador usa el mecanismo de su pasarela: Idempotency-Key o referencia
   * única). Lanza `GatewayUnavailableError` si vale la pena reintentar.
   */
  createCharge(request: ChargeRequest): Promise<ChargeResult>;

  /** Estado actual de un cobro: para conciliar cuando un webhook no llegó. */
  getCharge(chargeId: string): Promise<ChargeLookup>;

  /** Devuelve el dinero de un cobro aprobado (total). Idempotente por `paymentId`. */
  refund(request: RefundRequest): Promise<RefundResult>;
  getRefund(refundId: string): Promise<RefundLookup>;

  /** Verifica la firma del webhook y lo traduce. Una firma inválida nunca llega al dominio. */
  parseWebhook(webhook: IncomingWebhook): WebhookVerification;

  /** Lo que el navegador necesita para tokenizar con esta pasarela (nada secreto). */
  checkoutConfig(): Promise<CheckoutConfig>;
}

export interface ChargeRequest {
  paymentId: string;
  orderId: string;
  amountCents: number;
  currency: string;
  customerEmail: string;
  paymentMethod: PaymentMethod;
}

export type ChargeResult =
  /** La pasarela lo recibió; el resultado llegará por webhook (Wompi, simulador). */
  | { kind: 'pending'; chargeId: string | null }
  /** La pasarela respondió ya con el resultado (Stripe). */
  | {
      kind: 'settled';
      chargeId: string;
      succeeded: boolean;
      failureCode: string | null;
    }
  /** Rechazo definitivo antes de cobrar (token inválido, datos incompletos): no se reintenta. */
  | { kind: 'rejected'; code: string };

export type ChargeLookup =
  | { status: 'pending' | 'refunded' | 'not-found' }
  | { status: 'succeeded' }
  | { status: 'failed'; failureCode: string };

export interface RefundRequest {
  paymentId: string;
  orderId: string;
  chargeId: string;
  amountCents: number;
}

export type RefundResult =
  | { kind: 'pending'; refundId: string }
  | { kind: 'succeeded'; refundId: string }
  | { kind: 'failed'; reason: string };

export type RefundLookup =
  | { status: 'pending' | 'succeeded' | 'not-found' }
  | {
      status: 'failed';
      reason: string;
    };

export interface IncomingWebhook {
  /** Cuerpo exacto recibido: las firmas se calculan sobre estos bytes. */
  rawBody: string;
  headers: Record<string, string | undefined>;
  nowSeconds: number;
}

/** Lo que dice un webhook, ya traducido al idioma del dominio. */
export type GatewayNotification =
  | {
      type: 'charge';
      /** Único por notificación: el inbox lo usa para ignorar repetidos. */
      eventId: string;
      paymentId: string;
      chargeId: string;
      amountCents: number;
      outcome: 'succeeded' | 'failed';
      failureCode: string | null;
    }
  | {
      type: 'refund';
      eventId: string;
      paymentId: string;
      refundId: string;
      outcome: 'succeeded' | 'failed';
      reason: string | null;
    };

export type WebhookVerification =
  /** Firma válida. Puede no traer nada útil (eventos que no nos interesan). */
  | { kind: 'valid'; notifications: GatewayNotification[] }
  | { kind: 'invalid'; reason: string };

/** La pasarela no respondió, respondió 5xx o el circuito está abierto: se puede reintentar. */
export class GatewayUnavailableError extends Error {
  constructor(detail: string) {
    super(`Pasarela no disponible: ${detail}`);
    this.name = 'GatewayUnavailableError';
  }
}

/** Las pasarelas configuradas. Los pagos viejos se siguen atendiendo con la suya. */
export interface PaymentProviderRegistry {
  /** La que se usa para cobros nuevos (PAYMENT_PROVIDER). */
  readonly active: PaymentProvider;
  /** null si esa pasarela no está configurada. */
  get(name: PaymentProviderName): PaymentProvider | null;
}
