import { z } from 'zod';
import { paymentTokenSchema } from '../orders/orders.rpc.js';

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
} as const;

export const PAYMENT_COMMANDS = {
  CHARGE: 'payment.charge',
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

export const chargePaymentCommandSchema = z.object({
  orderId: z.uuid(),
  customerId: z.uuid(),
  amountCents: z.number().int().positive(),
  currency: z.string().length(3),
  paymentToken: paymentTokenSchema,
});

export type OrderLineRef = z.infer<typeof orderLineSchema>;
export type ReserveStockCommand = z.infer<typeof reserveStockCommandSchema>;
export type CommitStockCommand = z.infer<typeof commitStockCommandSchema>;
export type ReleaseStockCommand = z.infer<typeof releaseStockCommandSchema>;
export type ChargePaymentCommand = z.infer<typeof chargePaymentCommandSchema>;

export const SAGA_COMMANDS_SCHEMA_VERSION = 1;
