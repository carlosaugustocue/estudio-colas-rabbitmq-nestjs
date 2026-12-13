import { z } from 'zod';
import { paymentMethodSchema } from '../payments/payments.rpc.js';

/**
 * Comandos de la saga de checkout (exchange bookstore.commands, direct).
 * Un comando pide a un servicio concreto que haga algo; el servicio responde
 * publicando un evento con el resultado.
 */
export const INVENTORY_COMMANDS = {
  /** Aparta unidades para un pedido (no las descuenta todavía). */
  RESERVE: 'inventory.reserve',
  /** Convierte la reserva en venta: descuenta el stock. */
  COMMIT: 'inventory.commit',
  /** Compensación: devuelve las unidades reservadas. */
  RELEASE: 'inventory.release',
  /** Devolución de una venta ya hecha (pedido confirmado y luego cancelado). */
  RESTOCK: 'inventory.restock',
} as const;

export const PAYMENT_COMMANDS = {
  CHARGE: 'payment.charge',
  /** Devuelve el dinero de un pedido (cancelado, o pagado cuando ya no lo esperaba). */
  REFUND: 'payment.refund',
} as const;

const orderLineSchema = z.object({
  bookId: z.uuid(),
  quantity: z.number().int().positive(),
});

export const reserveStockCommandSchema = z.object({
  orderId: z.uuid(),
  items: z.array(orderLineSchema).min(1),
});

export const commitStockCommandSchema = z.object({ orderId: z.uuid() });

export const releaseStockCommandSchema = z.object({
  orderId: z.uuid(),
  reason: z.string().min(1).max(200),
});

export const restockCommandSchema = releaseStockCommandSchema;

export const chargePaymentCommandSchema = z.object({
  orderId: z.uuid(),
  customerId: z.uuid(),
  customerEmail: z.email(),
  amountCents: z.number().int().positive(),
  currency: z.string().length(3),
  paymentMethod: paymentMethodSchema,
});

export const refundPaymentCommandSchema = z.object({
  orderId: z.uuid(),
  reason: z.string().min(1).max(200),
});

export type OrderLineRef = z.infer<typeof orderLineSchema>;
export type ReserveStockCommand = z.infer<typeof reserveStockCommandSchema>;
export type CommitStockCommand = z.infer<typeof commitStockCommandSchema>;
export type ReleaseStockCommand = z.infer<typeof releaseStockCommandSchema>;
export type RestockCommand = z.infer<typeof restockCommandSchema>;
export type ChargePaymentCommand = z.infer<typeof chargePaymentCommandSchema>;
export type RefundPaymentCommand = z.infer<typeof refundPaymentCommandSchema>;

export const SAGA_COMMANDS_SCHEMA_VERSION = 1;
