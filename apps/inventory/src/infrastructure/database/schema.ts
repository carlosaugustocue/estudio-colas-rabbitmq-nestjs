import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { MOVEMENT_TYPES } from '@bookstore/contracts';

export const movementTypeEnum = pgEnum('movement_type', MOVEMENT_TYPES);

/** Bodegas. Las iniciales se crean en la migración 0001. */
export const warehouses = pgTable(
  'warehouses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex('warehouses_code_unique').on(t.code)],
);

/**
 * Copia local de los libros, alimentada por los eventos book.* de catalog.
 * No hay clave foránea hacia catalog: cada servicio tiene su propia base.
 */
export const books = pgTable('books', {
  bookId: uuid('book_id').primaryKey(),
  isbn: text('isbn').notNull(),
  title: text('title').notNull(),
  sellable: boolean('sellable').notNull(),
  /** Versión del libro en catalog: se ignoran los eventos más viejos que esta. */
  catalogVersion: integer('catalog_version').notNull(),
  lowStockThreshold: integer('low_stock_threshold').notNull().default(3),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const stockLevels = pgTable(
  'stock_levels',
  {
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.bookId),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    onHand: integer('on_hand').notNull().default(0),
    /** Apartado por pedidos en curso (desde la fase 3). */
    reserved: integer('reserved').notNull().default(0),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.bookId, t.warehouseId] }),
    // Última línea de defensa: aunque el código fallara, la BD no acepta estos estados.
    check('stock_on_hand_non_negative', sql`${t.onHand} >= 0`),
    check('stock_reserved_non_negative', sql`${t.reserved} >= 0`),
    check('stock_reserved_within_on_hand', sql`${t.reserved} <= ${t.onHand}`),
  ],
);

/** Kardex: historial de movimientos. Solo inserción (un trigger impide editar o borrar). */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.bookId),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    type: movementTypeEnum('type').notNull(),
    quantity: integer('quantity').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    reason: text('reason'),
    actorId: uuid('actor_id'),
    correlationId: text('correlation_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('stock_movements_book_created_idx').on(t.bookId, t.createdAt),
    check('stock_movements_quantity_non_zero', sql`${t.quantity} <> 0`),
  ],
);

/**
 * Inbox para idempotencia: un mensaje ya procesado por un consumidor no se
 * vuelve a aplicar aunque RabbitMQ lo entregue otra vez.
 */
export const processedMessages = pgTable(
  'processed_messages',
  {
    messageId: text('message_id').notNull(),
    consumer: text('consumer').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.consumer] })],
);

export const RESERVATION_STATUSES = [
  'RESERVED',
  'COMMITTED',
  'RELEASED',
  /** Vendida y luego devuelta (pedido pagado que se canceló). */
  'RETURNED',
] as const;
export const reservationStatusEnum = pgEnum(
  'reservation_status',
  RESERVATION_STATUSES,
);

/** Unidades apartadas para un pedido. Una por pedido: el order_id es la clave. */
export const reservations = pgTable('reservations', {
  orderId: uuid('order_id').primaryKey(),
  status: reservationStatusEnum('status').notNull().default('RESERVED'),
  /** Al vencer, la reserva se libera (lo hace la fase 4 con un mensaje retrasado). */
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** De qué bodega sale cada unidad reservada (un libro puede repartirse entre bodegas). */
export const reservationItems = pgTable(
  'reservation_items',
  {
    orderId: uuid('order_id')
      .notNull()
      .references(() => reservations.orderId),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.bookId),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    quantity: integer('quantity').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.bookId, t.warehouseId] }),
    check('reservation_items_quantity_positive', sql`${t.quantity} > 0`),
  ],
);

export { locks } from '@bookstore/common/database/locks.table.js';
