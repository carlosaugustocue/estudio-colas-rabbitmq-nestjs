import { asc, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { BookStock } from '@bookstore/contracts';
import type { InboxEntry } from '../../domain/ports.js';
import * as schema from './schema.js';

const { processedMessages, stockLevels, warehouses } = schema;

export type InventoryDb = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<InventoryDb['transaction']>[0]>[0];
export type Executor = InventoryDb | Tx;
export type BookRow = typeof schema.books.$inferSelect;

/**
 * Inbox: registra el mensaje como procesado. Devuelve false si ya lo estaba
 * (RabbitMQ lo entregó otra vez): quien llama no debe repetir el efecto.
 * Va en la misma transacción que el cambio, así ambos ocurren o ninguno.
 */
export async function claimInbox(tx: Tx, entry: InboxEntry): Promise<boolean> {
  const fresh = await tx
    .insert(processedMessages)
    .values(entry)
    .onConflictDoNothing()
    .returning({ messageId: processedMessages.messageId });
  return fresh.length > 0;
}

/** Stock de un libro por bodega, con su disponible (en bodega − reservado). */
export async function loadBookStock(
  db: Executor,
  book: BookRow,
): Promise<BookStock> {
  const levels = await db
    .select({
      warehouseCode: warehouses.code,
      warehouseName: warehouses.name,
      onHand: stockLevels.onHand,
      reserved: stockLevels.reserved,
    })
    .from(stockLevels)
    .innerJoin(warehouses, eq(warehouses.id, stockLevels.warehouseId))
    .where(eq(stockLevels.bookId, book.bookId))
    .orderBy(asc(warehouses.code));
  const withAvailable = levels.map((l) => ({
    ...l,
    available: l.onHand - l.reserved,
  }));
  return {
    bookId: book.bookId,
    isbn: book.isbn,
    title: book.title,
    sellable: book.sellable,
    lowStockThreshold: book.lowStockThreshold,
    totalAvailable: withAvailable.reduce((sum, l) => sum + l.available, 0),
    warehouses: withAvailable,
  };
}
