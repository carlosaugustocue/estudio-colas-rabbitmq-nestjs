import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  ORDER_STATUSES,
  SHIPPING_ZONES,
  type AppliedDiscount,
  type PaymentMethod,
  type ShippingAddress,
} from '@bookstore/contracts';

export const orderStatusEnum = pgEnum('order_status', ORDER_STATUSES);
export const shippingZoneEnum = pgEnum('shipping_zone', SHIPPING_ZONES);

/** Libreta de direcciones del cliente. El pedido guarda una copia, no una referencia. */
export const customerAddresses = pgTable(
  'customer_addresses',
  {
    id: uuid('id').primaryKey(),
    customerId: uuid('customer_id').notNull(),
    recipientName: text('recipient_name').notNull(),
    phone: text('phone').notNull(),
    line1: text('line1').notNull(),
    line2: text('line2'),
    city: text('city').notNull(),
    department: text('department').notNull(),
    postalCode: text('postal_code'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('customer_addresses_customer_idx').on(t.customerId)],
);

/**
 * Copia local de los libros, alimentada por los eventos book.* de catalog
 * (la misma fuente que usa inventory: un evento, varios consumidores).
 * Así orders arma el carrito sin preguntarle nada a catalog.
 */
export const books = pgTable('books', {
  bookId: uuid('book_id').primaryKey(),
  title: text('title').notNull(),
  priceCents: integer('price_cents').notNull(),
  /** Miniatura de la portada (la URL la decide catalog). */
  coverUrl: text('cover_url'),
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
    /** Suma de las líneas a precio congelado. */
    subtotalCents: integer('subtotal_cents').notNull(),
    /** Descuentos de promotions; total = subtotal - descuento. */
    discountCents: integer('discount_cents').notNull().default(0),
    discounts: jsonb('discounts')
      .$type<AppliedDiscount[]>()
      .notNull()
      .default([]),
    couponCode: text('coupon_code'),
    /** Envío según la zona de la dirección, y su descuento (envío gratis). */
    shippingCents: integer('shipping_cents').notNull().default(0),
    shippingDiscountCents: integer('shipping_discount_cents')
      .notNull()
      .default(0),
    shippingDiscount: jsonb('shipping_discount').$type<AppliedDiscount>(),
    /** Copia de la dirección al comprar (null en pedidos de antes de la fase 8). */
    shippingAddress: jsonb('shipping_address').$type<ShippingAddress>(),
    shippingZone: shippingZoneEnum('shipping_zone'),
    carrier: text('carrier'),
    trackingNumber: text('tracking_number'),
    shippedAt: timestamp('shipped_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    totalCents: integer('total_cents').notNull(),
    currency: text('currency').notNull(),
    /** Para notificar al cliente y porque algunas pasarelas (Wompi) lo exigen. */
    customerEmail: text('customer_email'),
    /** Token de un solo uso de la pasarela (+ aceptaciones); se borra al cerrar el pedido. Nunca la tarjeta. */
    paymentMethod: jsonb('payment_method').$type<PaymentMethod>(),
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
    /** La cola de despacho de bodega: pedidos por estado, los más viejos primero. */
    index('orders_status_created_idx').on(t.status, t.createdAt),
    check('orders_total_positive', sql`${t.totalCents} > 0`),
    check(
      'orders_total_matches',
      sql`${t.totalCents} = ${t.subtotalCents} - ${t.discountCents} + ${t.shippingCents} - ${t.shippingDiscountCents}`,
    ),
    check(
      'orders_shipping_discount_fits',
      sql`${t.shippingDiscountCents} between 0 and ${t.shippingCents}`,
    ),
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
    /** Mensaje que originó la nota: una nota por mensaje aunque llegue repetido. */
    sourceMessageId: text('source_message_id'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('order_history_order_idx').on(t.orderId, t.id),
    uniqueIndex('order_history_source_unique').on(t.sourceMessageId),
  ],
);
