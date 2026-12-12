import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { ORDER_STATUSES } from '@bookstore/contracts';

export const orderStatusEnum = pgEnum('order_status', ORDER_STATUSES);

/**
 * Copia local de los libros, alimentada por los eventos book.* de catalog
 * (la misma fuente que usa inventory: un evento, varios consumidores).
 * Así orders arma el carrito sin preguntarle nada a catalog.
 */
export const books = pgTable('books', {
  bookId: uuid('book_id').primaryKey(),
  title: text('title').notNull(),
  priceCents: integer('price_cents').notNull(),
  active: boolean('active').notNull(),
  version: integer('version').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** Carrito en Postgres: sobrevive a reinicios y no suma otra dependencia (ver ARQUITECTURA). */
export const cartItems = pgTable(
  'cart_items',
  {
    customerId: uuid('customer_id').notNull(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.bookId),
    quantity: integer('quantity').notNull(),
    addedAt: timestamp('added_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.customerId, t.bookId] }),
    check('cart_items_quantity_positive', sql`${t.quantity} > 0`),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey(),
    customerId: uuid('customer_id').notNull(),
    status: orderStatusEnum('status').notNull().default('PENDING'),
    totalCents: integer('total_cents').notNull(),
    currency: text('currency').notNull(),
    /** Token de un solo uso de la pasarela; se borra al cerrar el pedido. Nunca la tarjeta. */
    paymentToken: text('payment_token'),
    correlationId: text('correlation_id'),
    failureReason: text('failure_reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('orders_customer_created_idx').on(t.customerId, t.createdAt),
    check('orders_total_positive', sql`${t.totalCents} > 0`),
  ],
);

/** Líneas con el precio congelado al momento de comprar. */
export const orderLines = pgTable(
  'order_lines',
  {
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    bookId: uuid('book_id').notNull(),
    title: text('title').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
    quantity: integer('quantity').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.bookId] })],
);

/** Cada paso de la saga: permite ver cómo avanzó (o se cayó) un pedido. */
export const orderHistory = pgTable(
  'order_history',
  {
    id: serial('id').primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    status: orderStatusEnum('status').notNull(),
    note: text('note').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('order_history_order_idx').on(t.orderId, t.id)],
);
