import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, count, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DATABASE } from '@bookstore/common';
import type {
  Availability,
  BookSnapshotEvent,
  BookStock,
  Pagination,
  StockMovement,
  Warehouse,
} from '@bookstore/contracts';
import type {
  InboxEntry,
  InventoryRepository,
  MovementOutcome,
  NewMovement,
  SnapshotOutcome,
} from '../../domain/ports.js';
import * as schema from './schema.js';

const { books, processedMessages, stockLevels, stockMovements, warehouses } =
  schema;

type InventoryDb = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<InventoryDb['transaction']>[0]>[0];
type Executor = InventoryDb | Tx;
type BookRow = typeof books.$inferSelect;

/** Un movimiento rechazado: se lanza dentro de la transacción para deshacerla. */
class MovementRejected extends Error {
  constructor(
    readonly outcome: Exclude<MovementOutcome, { kind: 'recorded' }>,
  ) {
    super(outcome.kind);
  }
}

const toMovement = (
  row: typeof stockMovements.$inferSelect,
  warehouseCode: string,
): StockMovement => ({
  id: row.id,
  warehouseCode,
  type: row.type,
  quantity: row.quantity,
  balanceAfter: row.balanceAfter,
  reason: row.reason,
  actorId: row.actorId,
  correlationId: row.correlationId,
  createdAt: row.createdAt.toISOString(),
});

@Injectable()
export class DrizzleInventoryRepository implements InventoryRepository {
  constructor(@Inject(DATABASE) private readonly db: InventoryDb) {}

  applyBookSnapshot(
    snapshot: BookSnapshotEvent,
    inbox: InboxEntry,
  ): Promise<SnapshotOutcome> {
    return this.db.transaction(async (tx) => {
      // 1) Idempotencia: si el mensaje ya estaba en el inbox, no se hace nada.
      const fresh = await tx
        .insert(processedMessages)
        .values(inbox)
        .onConflictDoNothing()
        .returning({ messageId: processedMessages.messageId });
      if (fresh.length === 0) {
        return 'duplicate';
      }

      // 2) Orden: el upsert solo escribe si la versión que llega es más nueva.
      const applied = await tx
        .insert(books)
        .values({
          bookId: snapshot.bookId,
          isbn: snapshot.isbn,
          title: snapshot.title,
          sellable: snapshot.active,
          catalogVersion: snapshot.version,
        })
        .onConflictDoUpdate({
          target: books.bookId,
          set: {
            isbn: sql`excluded.isbn`,
            title: sql`excluded.title`,
            sellable: sql`excluded.sellable`,
            catalogVersion: sql`excluded.catalog_version`,
            updatedAt: new Date(),
          },
          setWhere: sql`excluded.catalog_version > ${books.catalogVersion}`,
        })
        .returning({ bookId: books.bookId });
      if (applied.length === 0) {
        return 'stale';
      }

      // 3) Una ficha de stock (en 0) por cada bodega activa.
      await tx.execute(sql`
        insert into stock_levels (book_id, warehouse_id)
        select ${snapshot.bookId}, id from warehouses where active
        on conflict do nothing`);
      return 'applied';
    });
  }

  async recordMovement(m: NewMovement): Promise<MovementOutcome> {
    try {
      return await this.db.transaction((tx) => this.applyMovement(tx, m));
    } catch (error: unknown) {
      if (error instanceof MovementRejected) {
        return error.outcome;
      }
      throw error;
    }
  }

  async getBookStock(bookId: string): Promise<BookStock | null> {
    const [book] = await this.db
      .select()
      .from(books)
      .where(eq(books.bookId, bookId));
    return book ? this.loadStock(this.db, book) : null;
  }

  async listMovements(
    bookId: string,
    pagination: Pagination,
  ): Promise<{ items: StockMovement[]; total: number }> {
    const [rows, [totalRow]] = await Promise.all([
      this.db
        .select({ movement: stockMovements, code: warehouses.code })
        .from(stockMovements)
        .innerJoin(warehouses, eq(warehouses.id, stockMovements.warehouseId))
        .where(eq(stockMovements.bookId, bookId))
        .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
        .limit(pagination.pageSize)
        .offset((pagination.page - 1) * pagination.pageSize),
      this.db
        .select({ value: count() })
        .from(stockMovements)
        .where(eq(stockMovements.bookId, bookId)),
    ]);
    return {
      items: rows.map((r) => toMovement(r.movement, r.code)),
      total: totalRow?.value ?? 0,
    };
  }

  async availability(bookIds: readonly string[]): Promise<Availability[]> {
    const rows = await this.db
      .select({
        bookId: books.bookId,
        sellable: books.sellable,
        available: sql<number>`coalesce(sum(${stockLevels.onHand} - ${stockLevels.reserved}), 0)::int`,
      })
      .from(books)
      .leftJoin(stockLevels, eq(stockLevels.bookId, books.bookId))
      .where(inArray(books.bookId, [...bookIds]))
      .groupBy(books.bookId);
    return rows.map((r) => ({
      bookId: r.bookId,
      available: r.available,
      inStock: r.sellable && r.available > 0,
    }));
  }

  async listWarehouses(): Promise<Warehouse[]> {
    return this.db
      .select({ code: warehouses.code, name: warehouses.name })
      .from(warehouses)
      .where(eq(warehouses.active, true))
      .orderBy(asc(warehouses.code));
  }

  private async applyMovement(
    tx: Tx,
    m: NewMovement,
  ): Promise<MovementOutcome> {
    const [warehouse] = await tx
      .select()
      .from(warehouses)
      .where(
        and(eq(warehouses.code, m.warehouseCode), eq(warehouses.active, true)),
      );
    if (!warehouse) {
      throw new MovementRejected({ kind: 'warehouse-not-found' });
    }

    // Bloquea la fila del libro: los movimientos del mismo libro van de uno
    // en uno, así el "antes" y el "después" del disponible total son exactos.
    const [book] = await tx
      .select()
      .from(books)
      .where(eq(books.bookId, m.bookId))
      .for('update');
    if (!book) {
      throw new MovementRejected({ kind: 'book-not-found' });
    }

    await tx
      .insert(stockLevels)
      .values({ bookId: m.bookId, warehouseId: warehouse.id })
      .onConflictDoNothing();
    const before = await this.loadStock(tx, book);

    // UPDATE condicional: solo se aplica si no deja menos de lo reservado.
    const [level] = await tx
      .update(stockLevels)
      .set({
        onHand: sql`${stockLevels.onHand} + ${m.delta}`,
        version: sql`${stockLevels.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(stockLevels.bookId, m.bookId),
          eq(stockLevels.warehouseId, warehouse.id),
          sql`${stockLevels.onHand} + ${m.delta} >= ${stockLevels.reserved}`,
        ),
      )
      .returning({ onHand: stockLevels.onHand });
    if (!level) {
      const current = before.warehouses.find(
        (w) => w.warehouseCode === m.warehouseCode,
      );
      throw new MovementRejected({
        kind: 'insufficient-stock',
        available: current?.available ?? 0,
      });
    }

    const [movement] = await tx
      .insert(stockMovements)
      .values({
        bookId: m.bookId,
        warehouseId: warehouse.id,
        type: m.type,
        quantity: m.delta,
        balanceAfter: level.onHand,
        reason: m.reason,
        actorId: m.actorId,
        correlationId: m.correlationId,
      })
      .returning();

    return {
      kind: 'recorded',
      movement: toMovement(movement, warehouse.code),
      availableBefore: before.totalAvailable,
      stock: await this.loadStock(tx, book),
    };
  }

  private async loadStock(db: Executor, book: BookRow): Promise<BookStock> {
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
}
