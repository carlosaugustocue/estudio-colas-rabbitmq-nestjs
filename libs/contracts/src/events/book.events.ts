import { z } from 'zod';

export const BOOK_EVENTS = {
  CREATED: 'book.created',
  UPDATED: 'book.updated',
  DEACTIVATED: 'book.deactivated',
  REACTIVATED: 'book.reactivated',
  PRICE_CHANGED: 'book.price-changed',
} as const;

/** Eventos que llevan la foto completa del libro. */
export const BOOK_SNAPSHOT_EVENTS = [
  BOOK_EVENTS.CREATED,
  BOOK_EVENTS.UPDATED,
  BOOK_EVENTS.DEACTIVATED,
  BOOK_EVENTS.REACTIVATED,
] as const;

/**
 * "Event-carried state transfer": el evento trae el estado actual del libro,
 * no solo lo que cambió. Así quien lo escucha guarda su propia copia sin
 * tener que preguntarle nada a catalog.
 *
 * `version` crece en cada cambio. Los mensajes pueden llegar desordenados,
 * así que el consumidor descarta los que traen una versión vieja.
 */
export const bookSnapshotEventSchema = z.object({
  bookId: z.uuid(),
  isbn: z.string().regex(/^\d{13}$/),
  title: z.string().min(1),
  priceCents: z.number().int().positive(),
  categories: z.array(z.string()),
  active: z.boolean(),
  version: z.number().int().positive(),
  /** URL de la miniatura de la portada. Opcional: los eventos anteriores no la traen. */
  coverThumbUrl: z.url().nullable().optional(),
  /** Campos que cambiaron (vacío en book.created). */
  changedFields: z.array(z.string()),
});

export const bookPriceChangedSchema = z.object({
  bookId: z.uuid(),
  version: z.number().int().positive(),
  previousPriceCents: z.number().int().positive(),
  newPriceCents: z.number().int().positive(),
});

export type BookSnapshotEvent = z.infer<typeof bookSnapshotEventSchema>;
export type BookPriceChangedPayload = z.infer<typeof bookPriceChangedSchema>;

export const BOOK_EVENTS_SCHEMA_VERSION = 1;
