import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  AppliedDiscount,
  PromotionRule,
  PromotionScope,
} from '@bookstore/contracts';
import { REDEMPTION_STATUSES } from '../../domain/ports.js';

export const redemptionStatusEnum = pgEnum(
  'redemption_status',
  REDEMPTION_STATUSES,
);

export const promotions = pgTable(
  'promotions',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    /** En mayúsculas. Null = promoción automática (sin cupón). */
    code: text('code'),
    rule: jsonb('rule').$type<PromotionRule>().notNull(),
    scope: jsonb('scope').$type<PromotionScope>().notNull(),
    minSubtotalCents: integer('min_subtotal_cents').notNull().default(0),
    stackable: boolean('stackable').notNull().default(false),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    maxUses: integer('max_uses'),
    maxUsesPerCustomer: integer('max_uses_per_customer'),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('promotions_code_unique').on(t.code),
    index('promotions_window_idx').on(t.active, t.startsAt, t.endsAt),
    check('promotions_dates', sql`${t.endsAt} > ${t.startsAt}`),
  ],
);

/** Un uso de una promoción por un pedido. Cuenta para los límites mientras no esté RELEASED. */
export const redemptions = pgTable(
  'redemptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    promotionId: uuid('promotion_id')
      .notNull()
      .references(() => promotions.id),
    orderId: uuid('order_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    /** El descuento tal como se aplicó (para responder igual si la petición se repite). */
    discount: jsonb('discount').$type<AppliedDiscount>().notNull(),
    status: redemptionStatusEnum('status').notNull().default('RESERVED'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('redemptions_promotion_order_unique').on(
      t.promotionId,
      t.orderId,
    ),
    index('redemptions_order_idx').on(t.orderId),
    index('redemptions_usage_idx').on(t.promotionId, t.status, t.customerId),
    index('redemptions_stale_idx').on(t.status, t.createdAt),
  ],
);

/** Copia local de las categorías de cada libro (eventos book.* de catalog). */
export const books = pgTable('books', {
  bookId: uuid('book_id').primaryKey(),
  categories: text('categories').array().notNull(),
  version: integer('version').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export { locks } from '@bookstore/common/database/locks.table.js';
