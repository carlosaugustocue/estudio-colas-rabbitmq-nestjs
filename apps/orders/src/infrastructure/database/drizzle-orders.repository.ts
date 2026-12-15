import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { TransactionContext } from '@bookstore/common';
import type {
  Address,
  BookSnapshotEvent,
  CartLine,
  Order,
  OrderSummary,
  Page,
  Pagination,
  ShippingAddress,
} from '@bookstore/contracts';
import {
  STORE_CURRENCY,
  type CreateOrderOutcome,
  type NewOrder,
  type OrderFilter,
  type OrdersRepository,
  type SaveAddressOutcome,
  type SagaOrder,
  type SetCartItemOutcome,
  type SnapshotOutcome,
  type TransitionOutcome,
  type TransitionRequest,
} from '../../domain/ports.js';
import { sameLines } from '../../domain/same-lines.js';
import * as schema from './schema.js';

const { books, cartItems, customerAddresses, orderHistory, orderLines, orders } =
  schema;

type OrdersDb = NodePgDatabase<typeof schema>;
type Executor =
  OrdersDb | Parameters<Parameters<OrdersDb['transaction']>[0]>[0];
type OrderRow = typeof orders.$inferSelect;
type AddressRow = typeof customerAddresses.$inferSelect;

const toSummary = (row: OrderRow): OrderSummary => ({
  id: row.id,
  customerId: row.customerId,
  status: row.status,
  subtotalCents: row.subtotalCents,
  discountCents: row.discountCents,
  shippingCents: row.shippingCents,
  shippingDiscountCents: row.shippingDiscountCents,
  shippingDiscount: row.shippingDiscount ?? null,
  totalCents: row.totalCents,
  discounts: row.discounts,
  couponCode: row.couponCode,
  shippingAddress: row.shippingAddress ?? null,
  shippingZone: row.shippingZone,
  shipment:
    row.carrier && row.trackingNumber && row.shippedAt
      ? {
          carrier: row.carrier,
          trackingNumber: row.trackingNumber,
          shippedAt: row.shippedAt.toISOString(),
          deliveredAt: row.deliveredAt?.toISOString() ?? null,
        }
      : null,
  currency: row.currency,
  failureReason: row.failureReason,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const toAddress = (row: AddressRow): Address => ({
  id: row.id,
  recipientName: row.recipientName,
  phone: row.phone,
  line1: row.line1,
  line2: row.line2,
  city: row.city,
  department: row.department,
  postalCode: row.postalCode,
  notes: row.notes,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const addressValues = (a: ShippingAddress) => ({
  recipientName: a.recipientName,
  phone: a.phone,
  line1: a.line1,
  line2: a.line2,
  city: a.city,
  department: a.department,
  postalCode: a.postalCode,
  notes: a.notes,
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
      // Eventos de antes de las portadas no la traen: entonces no se toca.
      ...(s.coverThumbUrl !== undefined ? { coverUrl: s.coverThumbUrl } : {}),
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
        shippingCents: newOrder.pricing.shippingCents ?? 0,
        shippingDiscountCents: newOrder.pricing.shippingDiscountCents,
        shippingDiscount: newOrder.pricing.shippingDiscount,
        shippingAddress: newOrder.shippingAddress,
        shippingZone: newOrder.shippingZone,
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
    { customerId, status }: OrderFilter,
    { page, pageSize }: Pagination,
  ): Promise<Page<OrderSummary>> {
    const where = and(
      customerId ? eq(orders.customerId, customerId) : undefined,
      status ? eq(orders.status, status) : undefined,
    );
    // Por estado (la cola de bodega) se atiende primero lo más viejo.
    const order = status ? asc(orders.createdAt) : desc(orders.createdAt);
    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(orders)
        .where(where)
        .orderBy(order)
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

      const now = new Date();
      const [updated] = await tx
        .update(orders)
        .set({
          status: r.to,
          failureReason: r.failureReason ?? current.failureReason,
          paymentMethod: r.clearPaymentMethod ? null : current.paymentMethod,
          ...(r.shipment && {
            carrier: r.shipment.carrier,
            trackingNumber: r.shipment.trackingNumber,
            shippedAt: now,
          }),
          ...(r.to === 'DELIVERED' && { deliveredAt: now }),
          updatedAt: now,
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
      shipment:
        row.carrier && row.trackingNumber
          ? { carrier: row.carrier, trackingNumber: row.trackingNumber }
          : null,
    };
  }

  async listAddresses(customerId: string): Promise<Address[]> {
    const rows = await this.db
      .select()
      .from(customerAddresses)
      .where(eq(customerAddresses.customerId, customerId))
      .orderBy(asc(customerAddresses.createdAt));
    return rows.map(toAddress);
  }

  async getAddress(customerId: string, id: string): Promise<Address | null> {
    const [row] = await this.db
      .select()
      .from(customerAddresses)
      .where(
        and(
          eq(customerAddresses.id, id),
          eq(customerAddresses.customerId, customerId),
        ),
      );
    return row ? toAddress(row) : null;
  }

  saveAddress(
    customerId: string,
    id: string | null,
    address: ShippingAddress,
    max: number,
  ): Promise<SaveAddressOutcome> {
    return this.db.transaction(async (tx) => {
      const mine = and(
        eq(customerAddresses.customerId, customerId),
        id ? eq(customerAddresses.id, id) : undefined,
      );
      if (id) {
        const [updated] = await tx
          .update(customerAddresses)
          .set({ ...addressValues(address), updatedAt: new Date() })
          .where(mine)
          .returning();
        return updated
          ? { kind: 'saved', address: toAddress(updated) }
          : { kind: 'not-found' };
      }
      // Serializa las altas del mismo cliente para que el tope sea fiable.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`addresses:${customerId}`}))`,
      );
      const [{ total }] = await tx
        .select({ total: count() })
        .from(customerAddresses)
        .where(mine);
      if (total >= max) {
        return { kind: 'too-many' };
      }
      const [created] = await tx
        .insert(customerAddresses)
        .values({ id: randomUUID(), customerId, ...addressValues(address) })
        .returning();
      return { kind: 'saved', address: toAddress(created) };
    });
  }

  async deleteAddress(customerId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(customerAddresses)
      .where(
        and(
          eq(customerAddresses.id, id),
          eq(customerAddresses.customerId, customerId),
        ),
      )
      .returning({ id: customerAddresses.id });
    return deleted.length > 0;
  }

  private async loadCart(
    db: Executor,
    customerId: string,
  ): Promise<CartLine[]> {
    const rows = await db
      .select({
        bookId: cartItems.bookId,
        title: books.title,
        coverUrl: books.coverUrl,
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
        // El pedido guarda lo que se compró, no la portada (puede cambiar después).
        coverUrl: null,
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
