import { z } from 'zod';

/**
 * Protocolo HTTP del simulador de pasarela (solo para desarrollo y pruebas).
 * Imita a Stripe/Wompi: el cliente tokeniza la tarjeta en la pasarela, el
 * comercio cobra con el token y la pasarela avisa el resultado por webhook.
 * Wompi y Stripe tienen sus propios protocolos, en sus adaptadores.
 */
export const GATEWAY_SIGNATURE_HEADER = 'x-gateway-signature';
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
/** Tolerancia de la marca de tiempo de la firma: más vieja se rechaza (contra replay). */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

export const tokenizeCardSchema = z.object({
  number: z.string().regex(/^\d{13,19}$/),
  expMonth: z.number().int().min(1).max(12),
  expYear: z.number().int().min(2000).max(2100),
  cvc: z.string().regex(/^\d{3,4}$/),
});

export const createChargeSchema = z.object({
  amountCents: z.number().int().positive(),
  currency: z.string().length(3),
  token: z.string().min(1),
  metadata: z.object({ paymentId: z.uuid(), orderId: z.uuid() }),
});

export const CHARGE_STATUSES = ['processing', 'succeeded', 'failed'] as const;

export const chargeSchema = z.object({
  id: z.string(),
  status: z.enum(CHARGE_STATUSES),
  amountCents: z.number().int(),
  currency: z.string(),
  failureCode: z.string().nullable(),
  metadata: z.object({ paymentId: z.uuid(), orderId: z.uuid() }),
});

export const createRefundSchema = z.object({
  chargeId: z.string().min(1),
  amountCents: z.number().int().positive(),
});

export const REFUND_STATUSES = ['pending', 'succeeded', 'failed'] as const;

export const refundSchema = z.object({
  id: z.string(),
  chargeId: z.string(),
  status: z.enum(REFUND_STATUSES),
  amountCents: z.number().int(),
  metadata: z.object({ paymentId: z.uuid(), orderId: z.uuid() }),
});

export const webhookEventSchema = z.discriminatedUnion('type', [
  z.object({
    /** Único por evento: payments lo usa para ignorar webhooks repetidos. */
    id: z.string().min(1),
    type: z.enum(['charge.succeeded', 'charge.failed']),
    created: z.number().int(),
    data: chargeSchema,
  }),
  z.object({
    id: z.string().min(1),
    type: z.enum(['refund.succeeded', 'refund.failed']),
    created: z.number().int(),
    data: refundSchema,
  }),
]);

export type TokenizeCardRequest = z.infer<typeof tokenizeCardSchema>;
export type CreateChargeRequest = z.infer<typeof createChargeSchema>;
export type Charge = z.infer<typeof chargeSchema>;
export type CreateRefundRequest = z.infer<typeof createRefundSchema>;
export type Refund = z.infer<typeof refundSchema>;
export type WebhookEvent = z.infer<typeof webhookEventSchema>;
