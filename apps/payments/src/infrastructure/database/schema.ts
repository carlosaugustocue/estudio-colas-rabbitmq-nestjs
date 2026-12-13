import { sql } from 'drizzle-orm';
import {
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
import { PAYMENT_PROVIDERS } from '@bookstore/contracts';
import { PAYMENT_STATUSES } from '../../domain/ports.js';

export const paymentStatusEnum = pgEnum('payment_status', PAYMENT_STATUSES);
export const paymentProviderEnum = pgEnum(
  'payment_provider',
  PAYMENT_PROVIDERS,
);

/**
 * Un pago por pedido. Nunca se guarda el número de tarjeta ni el token:
 * solo el id del cargo que devuelve la pasarela.
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    /** Pasarela con la que se creó: webhooks, devoluciones y conciliación usan esta. */
    provider: paymentProviderEnum('provider').notNull().default('simulator'),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    status: paymentStatusEnum('status').notNull().default('PENDING'),
    providerChargeId: text('provider_charge_id'),
    failureCode: text('failure_code'),
    refundId: text('refund_id'),
    correlationId: text('correlation_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Es la barrera contra el doble cobro: un segundo pago del mismo pedido no se puede crear.
    uniqueIndex('payments_order_unique').on(t.orderId),
    uniqueIndex('payments_charge_unique').on(t.provider, t.providerChargeId),
    // La conciliación busca los que siguen esperando a la pasarela (por estado
    // y antigüedad). No es un índice parcial: Postgres no acepta en su
    // predicado un valor de enum recién creado ni un cast enum→text.
    index('payments_waiting_idx').on(t.status, t.updatedAt),
    check('payments_amount_positive', sql`${t.amountCents} > 0`),
  ],
);

/** Inbox: eventos de la pasarela ya procesados (los webhooks pueden llegar repetidos). */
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

export { locks } from '@bookstore/common/database/locks.table.js';
