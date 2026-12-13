import { bigint, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * Tabla de locks. Cada servicio la incluye en su schema
 * (`export { locks } from '@bookstore/common/database/locks.table.js'`)
 * para que drizzle-kit la cree en su propia base de datos.
 */
export const locks = pgTable('locks', {
  key: text('key').primaryKey(),
  owner: text('owner').notNull(),
  /** Crece en cada adquisición: quien escribe con un token viejo sabe que ya no manda. */
  fencingToken: bigint('fencing_token', { mode: 'number' }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});
