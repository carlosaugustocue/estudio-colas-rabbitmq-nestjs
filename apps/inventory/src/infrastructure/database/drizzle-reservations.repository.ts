import { Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { TransactionContext } from '@bookstore/common';
import type {
  OrderLineRef,
  ReserveStockCommand,
  StockReservationFailedPayload,
} from '@bookstore/contracts';
import type {
  InboxEntry,
  ReservationOutcome,
  ReservationsRepository,
  ReserveOutcome,
  StockChange,
} from '../../domain/ports.js';
import * as schema from './schema.js';
import {
  claimInbox,
  loadBookStock,
  type BookRow,
  type InventoryDb,
  type Tx,
} from './stock-queries.js';

const { books, reservationItems, reservations, stockLevels, stockMovements } =
  schema;

type Unavailable = StockReservationFailedPayload['unavailable'][number];

interface Allocation {
  warehouseId: string;
  quantity: number;
}

interface BookPlan {
  book: BookRow;
  availableBefore: number;
  allocations: Allocation[];
}

/** Junta líneas repetidas del mismo libro y las ordena por id (orden fijo de bloqueo: evita deadlocks). */
export function normalizeLines(items: readonly OrderLineRef[]): OrderLineRef[] {
  const totals = new Map<string, number>();
  for (const { bookId, quantity } of items) {
    totals.set(bookId, (totals.get(bookId) ?? 0) + quantity);
  }
  return [...totals.entries()]
    .map(([bookId, quantity]) => ({ bookId, quantity }))
    .sort((a, b) => a.bookId.localeCompare(b.bookId));
}

/** Reparte una cantidad empezando por la bodega con más disponible. */
export function allocate(
  levels: readonly { warehouseId: string; available: number }[],
  quantity: number,
): Allocation[] {
  const allocations: Allocation[] = [];
  let pending = quantity;
  for (const level of levels) {
    if (pending === 0) break;
    const take = Math.min(level.available, pending);
    if (take > 0) {
      allocations.push({ warehouseId: level.warehouseId, quantity: take });
      pending -= take;
    }
  }
  return pending === 0 ? allocations : [];
}

@Injectable()
export class DrizzleReservationsRepository implements ReservationsRepository {
  constructor(private readonly transactions: TransactionContext) {}

  /** La transacción de la unidad de trabajo en curso, o la base si no hay. */
  private get db(): InventoryDb {
    return this.transactions.db as unknown as InventoryDb;
  }

  reserve(
    command: ReserveStockCommand,
    inbox: InboxEntry,
    expiresAt: Date,
  ): Promise<ReserveOutcome> {
    return this.db.transaction(async (tx) => {
      if (!(await claimInbox(tx, inbox))) {
        return { kind: 'duplicate' };
      }
      const [existing] = await tx
        .select({ orderId: reservations.orderId })
        .from(reservations)
        .where(eq(reservations.orderId, command.orderId));
      if (existing) {
        return { kind: 'duplicate' };
      }

      // 1) Planear sin escribir: bloquear cada libro y ver si alcanza.
      const plans: BookPlan[] = [];
      const unavailable: Unavailable[] = [];
      for (const line of normalizeLines(command.items)) {
        const plan = await this.planLine(tx, line);
        if ('requested' in plan) unavailable.push(plan);
        else plans.push(plan);
      }
      // Todo o nada: si falta un solo libro, no se aparta ninguno.
      if (unavailable.length > 0) {
        return { kind: 'failed', unavailable };
      }

      // 2) Escribir la reserva.
      await tx
        .insert(reservations)
        .values({ orderId: command.orderId, expiresAt });
      const changes: StockChange[] = [];
      for (const plan of plans) {
        for (const a of plan.allocations) {
          await tx
            .update(stockLevels)
            .set({
              reserved: sql`${stockLevels.reserved} + ${a.quantity}`,
              version: sql`${stockLevels.version} + 1`,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(stockLevels.bookId, plan.book.bookId),
                eq(stockLevels.warehouseId, a.warehouseId),
              ),
            );
          await tx.insert(reservationItems).values({
            orderId: command.orderId,
            bookId: plan.book.bookId,
            warehouseId: a.warehouseId,
            quantity: a.quantity,
          });
        }
        changes.push({
          availableBefore: plan.availableBefore,
          stock: await loadBookStock(tx, plan.book),
        });
      }
      return { kind: 'reserved', expiresAt, changes };
    });
  }

  commit(
    orderId: string,
    inbox: InboxEntry,
    correlationId: string | null,
  ): Promise<ReservationOutcome> {
    return this.settle(
      orderId,
      inbox,
      'RESERVED',
      'COMMITTED',
      async (tx, item) => {
        // La venta saca las unidades de bodega y de lo reservado a la vez.
        const [level] = await tx
          .update(stockLevels)
          .set({
            onHand: sql`${stockLevels.onHand} - ${item.quantity}`,
            reserved: sql`${stockLevels.reserved} - ${item.quantity}`,
            version: sql`${stockLevels.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(stockLevels.bookId, item.bookId),
              eq(stockLevels.warehouseId, item.warehouseId),
            ),
          )
          .returning({ onHand: stockLevels.onHand });
        await tx.insert(stockMovements).values({
          bookId: item.bookId,
          warehouseId: item.warehouseId,
          type: 'SALE',
          quantity: -item.quantity,
          balanceAfter: level.onHand,
          reason: `Venta del pedido ${orderId}`,
          correlationId,
        });
      },
    );
  }

  release(orderId: string, inbox: InboxEntry): Promise<ReservationOutcome> {
    return this.settle(
      orderId,
      inbox,
      'RESERVED',
      'RELEASED',
      async (tx, item) => {
        await tx
          .update(stockLevels)
          .set({
            reserved: sql`${stockLevels.reserved} - ${item.quantity}`,
            version: sql`${stockLevels.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(stockLevels.bookId, item.bookId),
              eq(stockLevels.warehouseId, item.warehouseId),
            ),
          );
      },
    );
  }

  restock(
    orderId: string,
    inbox: InboxEntry,
    correlationId: string | null,
  ): Promise<ReservationOutcome> {
    return this.settle(
      orderId,
      inbox,
      'COMMITTED',
      'RETURNED',
      async (tx, item) => {
        // Las unidades vendidas vuelven a la misma bodega de la que salieron.
        const [level] = await tx
          .update(stockLevels)
          .set({
            onHand: sql`${stockLevels.onHand} + ${item.quantity}`,
            version: sql`${stockLevels.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(stockLevels.bookId, item.bookId),
              eq(stockLevels.warehouseId, item.warehouseId),
            ),
          )
          .returning({ onHand: stockLevels.onHand });
        await tx.insert(stockMovements).values({
          bookId: item.bookId,
          warehouseId: item.warehouseId,
          type: 'RETURN',
          quantity: item.quantity,
          balanceAfter: level.onHand,
          reason: `Devolución del pedido ${orderId}`,
          correlationId,
        });
      },
    );
  }

  /** Mueve una reserva de `from` a `target` aplicando `apply` a cada línea. */
  private settle(
    orderId: string,
    inbox: InboxEntry,
    from: 'RESERVED' | 'COMMITTED',
    target: 'COMMITTED' | 'RELEASED' | 'RETURNED',
    apply: (
      tx: Tx,
      item: typeof reservationItems.$inferSelect,
    ) => Promise<void>,
  ): Promise<ReservationOutcome> {
    return this.db.transaction(async (tx) => {
      if (!(await claimInbox(tx, inbox))) {
        return 'duplicate';
      }
      const [reservation] = await tx
        .select()
        .from(reservations)
        .where(eq(reservations.orderId, orderId))
        .for('update');
      if (!reservation) {
        return 'not-found';
      }
      if (reservation.status === target) {
        return 'duplicate';
      }
      if (reservation.status !== from) {
        return 'not-reserved';
      }

      const items = await tx
        .select()
        .from(reservationItems)
        .where(eq(reservationItems.orderId, orderId));
      for (const item of items) {
        await apply(tx, item);
      }
      await tx
        .update(reservations)
        .set({ status: target, updatedAt: new Date() })
        .where(eq(reservations.orderId, orderId));
      return 'done';
    });
  }

  private async planLine(
    tx: Tx,
    line: OrderLineRef,
  ): Promise<BookPlan | Unavailable> {
    const [book] = await tx
      .select()
      .from(books)
      .where(eq(books.bookId, line.bookId))
      .for('update');
    if (!book || !book.sellable) {
      return { bookId: line.bookId, requested: line.quantity, available: 0 };
    }
    const available = sql<number>`${stockLevels.onHand} - ${stockLevels.reserved}`;
    const levels = await tx
      .select({ warehouseId: stockLevels.warehouseId, available })
      .from(stockLevels)
      .where(eq(stockLevels.bookId, line.bookId))
      .orderBy(desc(available));
    const total = levels.reduce((sum, l) => sum + l.available, 0);
    const allocations = allocate(levels, line.quantity);
    if (allocations.length === 0) {
      return {
        bookId: line.bookId,
        requested: line.quantity,
        available: total,
      };
    }
    return { book, availableBefore: total, allocations };
  }
}
