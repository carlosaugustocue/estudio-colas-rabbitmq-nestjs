import { z } from 'zod';

/** Respuestas de inventory a los comandos de la saga. */
export const RESERVATION_EVENTS = {
  RESERVED: 'stock.reserved',
  RESERVATION_FAILED: 'stock.reservation-failed',
  COMMITTED: 'stock.committed',
  RELEASED: 'stock.released',
  RESTOCKED: 'stock.restocked',
} as const;

export const PAYMENT_EVENTS = {
  SUCCEEDED: 'payment.succeeded',
  FAILED: 'payment.failed',
  REFUNDED: 'payment.refunded',
  /** La pasarela no pudo devolver el dinero: requiere intervención manual. */
  REFUND_FAILED: 'payment.refund-failed',
} as const;

/** Lo que orders anuncia al resto del sistema (promotions y notifications los escuchan). */
export const ORDER_EVENTS = {
  PLACED: 'order.placed',
  CONFIRMED: 'order.confirmed',
  REJECTED: 'order.rejected',
  PAYMENT_FAILED: 'order.payment-failed',
  EXPIRED: 'order.expired',
  CANCELLED: 'order.cancelled',
  /** Fase 8: lo que pasa después del pago, cuando bodega despacha. */
  PREPARING: 'order.preparing',
  SHIPPED: 'order.shipped',
  DELIVERED: 'order.delivered',
} as const;

export const stockReservedSchema = z.object({
  orderId: z.uuid(),
  expiresAt: z.iso.datetime(),
});

export const stockReservationFailedSchema = z.object({
  orderId: z.uuid(),
  unavailable: z.array(
    z.object({
      bookId: z.uuid(),
      requested: z.number().int(),
      available: z.number().int(),
    }),
  ),
});

export const stockOrderRefSchema = z.object({ orderId: z.uuid() });

export const paymentSucceededSchema = z.object({
  paymentId: z.uuid(),
  orderId: z.uuid(),
  amountCents: z.number().int().positive(),
  currency: z.string().length(3),
});

export const paymentFailedSchema = z.object({
  paymentId: z.uuid(),
  orderId: z.uuid(),
  /** Código de la pasarela (ej. insufficient_funds). */
  reason: z.string().min(1),
});

export const paymentRefundedSchema = z.object({
  paymentId: z.uuid(),
  orderId: z.uuid(),
  amountCents: z.number().int().positive(),
});

export const paymentRefundFailedSchema = z.object({
  paymentId: z.uuid(),
  orderId: z.uuid(),
  reason: z.string().min(1),
});

export const orderEventSchema = z.object({
  orderId: z.uuid(),
  customerId: z.uuid(),
  status: z.string(),
  totalCents: z.number().int(),
  currency: z.string().length(3),
  reason: z.string().nullable(),
  /** Para avisarle al cliente por correo (fase 6). Opcional: eventos viejos no lo traen. */
  customerEmail: z.email().nullable().optional(),
  /** Transportadora y guía, en order.shipped y order.delivered (fase 8). */
  shipment: z
    .object({ carrier: z.string(), trackingNumber: z.string() })
    .nullable()
    .optional(),
});

export type StockReservedPayload = z.infer<typeof stockReservedSchema>;
export type StockReservationFailedPayload = z.infer<
  typeof stockReservationFailedSchema
>;
export type StockOrderRefPayload = z.infer<typeof stockOrderRefSchema>;
export type PaymentSucceededPayload = z.infer<typeof paymentSucceededSchema>;
export type PaymentFailedPayload = z.infer<typeof paymentFailedSchema>;
export type PaymentRefundedPayload = z.infer<typeof paymentRefundedSchema>;
export type PaymentRefundFailedPayload = z.infer<
  typeof paymentRefundFailedSchema
>;
export type OrderEventPayload = z.infer<typeof orderEventSchema>;

export const SAGA_EVENTS_SCHEMA_VERSION = 1;
