import { z } from 'zod';

export const STOCK_EVENTS = {
  /** El disponible total de un libro bajó hasta el umbral (o por debajo). */
  LOW: 'stock.low',
} as const;

/**
 * Se publica solo al cruzar el umbral hacia abajo, no en cada movimiento
 * por debajo: así no llueven alertas repetidas.
 */
export const stockLowSchema = z.object({
  bookId: z.uuid(),
  isbn: z.string(),
  title: z.string(),
  available: z.number().int(),
  threshold: z.number().int().nonnegative(),
});

export type StockLowPayload = z.infer<typeof stockLowSchema>;

export const STOCK_EVENTS_SCHEMA_VERSION = 1;
