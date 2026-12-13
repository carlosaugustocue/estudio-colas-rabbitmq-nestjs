import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { TransactionContext } from '@bookstore/common';
import type {
  BookSnapshotEvent,
  CartLine,
  Order,
  OrderSummary,
  Page,
  Pagination,
} from '@bookstore/contracts';
import {
  STORE_CURRENCY,
  type CreateOrderOutcome,
  type NewOrder,
  type OrdersRepository,
  type SagaOrder,
  type SetCartItemOutcome,
  type SnapshotOutcome,
  type TransitionOutcome,
  type TransitionRequest,
} from '../../domain/ports.js';
import { sameLines } from '../../domain/same-lines.js';
import * as schema from './schema.js';

const { books, cartItems, orderHistory, orderLines, orders } = schema;

type OrdersDb = NodePgDatabase<typeof schema>;
type Executor =
  OrdersDb | Parameters<Parameters<OrdersDb['transaction']>[0]>[0];
type OrderRow = typeof orders.$inferSelect;

const toSummary = (row: OrderRow): OrderSummary => ({
  id: row.id,
  customerId: row.customerId,
  status: row.status,
  subtotalCents: row.subtotalCents,
  discountCents: row.discountCents,
  totalCents: row.totalCents,
  discounts: row.discounts,
  couponCode: row.couponCode,
  currency: row.currency,
  failureReason: row.failureReason,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

@Injectable()
export class DrizzleOrdersRepository implements OrdersRepository {
  constructor(private readonly transactions: TransactionContext) {}

  /** La transacción de la unidad de trabajo en curso, o la base si no hay. */
  private get db(): OrdersDb {
    return this.transactions.db as unknown as OrdersDb;
  }

  /** Upsert que solo acepta versiones más nuevas (los eventos pueden llegar desordenados). */
  async applyBookSnapshot(s: BookSnapshotEvent): Promise<SnapshotOutcome> {
    const values = {
      title: s.title,
      priceCents: s.priceCents,
      active: s.active,
      version: s.version,
      updatedAt: new Date(),
    };
    const written = await this.db
      .insert(books)
      .values({ bookId: s.bookId, ...values })
      .onConflictDoUpdate({
        target: books.bookId,
        set: values,
        setWhere: sql`${books.version} < ${s.version}`,
      })
      .returning({ bookId: books.bookId });
    return written.length > 0 ? 'applied' : 'stale';
  }

  getCart(customerId: string): Promise<CartLine[]> {
    return this.loadCart(this.db, customerId);
  }

  async setCartItem(
    customerId: string,
    bookId: string,
    quantity: number,
    maxLines: number,
  ): Promise<SetCartItemOutcome> {
    if (quantity === 0) {
      await this.db
        .delete(cartItems)
        .where(
          and(
            eq(cartItems.customerId, customerId),
            eq(cartItems.bookId, bookId),
          ),
        );
      return 'ok';
    }
    return this.db.transaction(async (tx) => {
      const [book] = await tx
        .select()
        .from(books)
        .where(eq(books.bookId, bookId));
      if (!book) return 'book-not-found';
      if (!book.active) return 'book-inactive';

      // Serializa los cambios del mismo carrito para que el límite de líneas sea fiable.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${customerId}))`,
      );
      const lines = await tx
        .select({ bookId: cartItems.bookId })
        .from(cartItems)
        .where(eq(cartItems.customerId, customerId));
      const isNewLine = !lines.some((l) => l.bookId === bookId);
      if (isNewLine && lines.length >= maxLines) return 'too-many-lines';

      await tx
        .insert(cartItems)
        .values({ customerId, bookId, quantity })
        .onConflictDoUpdate({
          target: [cartItems.customerId, cartItems.bookId],
          set: { quantity },
        });
      return 'ok';
    });
  }

  async clearCart(customerId: string): Promise<void> {
    await this.db.delete(cartItems).where(eq(cartItems.customerId, customerId));
  }

  createOrderFromCart(newOrder: NewOrder): Promise<CreateOrderOutcome> {
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${newOrder.customerId}))`,
      );
      const lines = await this.loadCart(tx, newOrder.customerId);
      if (lines.length === 0) {
        return { kind: 'empty-cart' };
      }
      const inactive = await tx
        .select({ title: books.title })
        .from(books)
        .where(
          and(
            inArray(
              books.bookId,
              lines.map((l) => l.bookId),
            ),
            eq(books.active, false),
          ),
        );
      if (inactive.length > 0) {
        return { kind: 'unavailable', titles: inactive.map((b) => b.title) };
      }
      // Los descuentos se calcularon sobre `quotedLines`: si el carrito ya no
      // es el mismo (otra pestaña agregó un libro, cambió un precio), no valen.
      if (!sameLines(lines, newOrder.quotedLines)) {
        return { kind: 'cart-changed' };
      }

      const id = newOrder.id;
      await tx.insert(orders).values({
        id,
        customerId: newOrder.customerId,
        subtotalCents: newOrder.pricing.subtotalCents,
        discountCents: newOrder.pricing.discountCents,
        discounts: newOrder.pricing.discounts,
        couponCode: newOrder.couponCode,
        totalCents: newOrder.pricing.totalCents,
        currency: STORE_CURRENCY,
        customerEmail: newOrder.customerEmail,
        paymentMethod: newOrder.paymentMethod,
        correlationId: newOrder.correlationId,
      });
      await tx.insert(orderLines).values(
        lines.map((l) => ({
          orderId: id,
          bookId: l.bookId,
          title: l.title,
          unitPriceCents: l.unitPriceCents,
          quantity: l.quantity,
        })),
      );
      await tx
        .insert(orderHistory)
        .values({ orderId: id, status: 'PENDING', note: 'Pedido creado' });
      await tx
        .delete(cartItems)
        .where(eq(cartItems.customerId, newOrder.customerId));

      const order = await this.loadOrder(tx, id);
      if (!order) throw new Error('El pedido recién creado no se encontró');
      return { kind: 'created', order };
    });
  }

  getOrder(orderId: string): Promise<Order | null> {
    return this.loadOrder(this.db, orderId);
  }

  async listOrders(
    customerId: string | null,
    { page, pageSize }: Pagination,
  ): Promise<Page<OrderSummary>> {
    const where = customerId ? eq(orders.customerId, customerId) : undefined;
    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(orders)
        .where(where)
        .orderBy(desc(orders.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ total: count() }).from(orders).where(where),
    ]);
    return { items: rows.map(toSummary), total, page, pageSize };
  }

  transition(r: TransitionRequest): Promise<TransitionOutcome> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, r.orderId))
        .for('update');
      if (!current) {
        return { kind: 'not-found' };
      }
      if (current.status === r.to) {
        return { kind: 'already', order: await this.sagaOrder(tx, current) };
      }
      if (!r.from.includes(current.status)) {
        return { kind: 'ignored', current: current.status };
      }

      const [updated] = await tx
        .update(orders)
        .set({
          status: r.to,
          failureReason: r.failureReason ?? current.failureReason,
          paymentMethod: r.clearPaymentMethod ? null : current.paymentMethod,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, r.orderId))
        .returning();
      await tx
        .insert(orderHistory)
        .values({ orderId: r.orderId, status: r.to, note: r.note });
      return { kind: 'applied', order: await this.sagaOrder(tx, updated) };
    });
  }

  async addNote(
    orderId: string,
    note: string,
    messageId: string,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, orderId));
      if (!current) return false;
      const inserted = await tx
        .insert(orderHistory)
        .values({
          orderId,
          status: current.status,
          note,
          sourceMessageId: messageId,
        })
        .onConflictDoNothing()
        .returning({ id: orderHistory.id });
      return inserted.length > 0;
    });
  }

  private async sagaOrder(db: Executor, row: OrderRow): Promise<SagaOrder> {
    const items = await db
      .select({ bookId: orderLines.bookId, quantity: orderLines.quantity })
      .from(orderLines)
      .where(eq(orderLines.orderId, row.id))
      .orderBy(asc(orderLines.bookId));
    return {
      id: row.id,
      customerId: row.customerId,
      status: row.status,
      totalCents: row.totalCents,
      currency: row.currency,
      customerEmail: row.customerEmail,
      paymentMethod: row.paymentMethod,
      correlationId: row.correlationId,
      items,
    };
  }

  private async loadCart(
    db: Executor,
    customerId: string,
  ): Promise<CartLine[]> {
    const rows = await db
      .select({
        bookId: cartItems.bookId,
        title: books.title,
        unitPriceCents: books.priceCents,
        quantity: cartItems.quantity,
      })
      .from(cartItems)
      .innerJoin(books, eq(books.bookId, cartItems.bookId))
      .where(eq(cartItems.customerId, customerId))
      .orderBy(asc(cartItems.addedAt));
    return rows.map((r) => ({
      ...r,
      lineTotalCents: r.unitPriceCents * r.quantity,
    }));
  }

  private async loadOrder(
    db: Executor,
    orderId: string,
  ): Promise<Order | null> {
    const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
    if (!row) {
      return null;
    }
    const [lines, history] = await Promise.all([
      db
        .select()
        .from(orderLines)
        .where(eq(orderLines.orderId, orderId))
        .orderBy(asc(orderLines.title)),
      db
        .select()
        .from(orderHistory)
        .where(eq(orderHistory.orderId, orderId))
        .orderBy(asc(orderHistory.id)),
    ]);
    return {
      ...toSummary(row),
      items: lines.map((l) => ({
        bookId: l.bookId,
        title: l.title,
        unitPriceCents: l.unitPriceCents,
        quantity: l.quantity,
        lineTotalCents: l.unitPriceCents * l.quantity,
      })),
      history: history.map((h) => ({
        status: h.status,
        note: h.note,
        at: h.at.toISOString(),
      })),
    };
  }
}
