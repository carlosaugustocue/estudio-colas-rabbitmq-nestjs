import { sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { NOTIFICATION_TYPES, ROLES } from '@bookstore/contracts';
import { EMAIL_STATUSES } from '../../domain/ports.js';

export const notificationTypeEnum = pgEnum(
  'notification_type',
  NOTIFICATION_TYPES,
);
export const emailStatusEnum = pgEnum('email_status', EMAIL_STATUSES);
export const roleEnum = pgEnum('role', ROLES);

/**
 * Un aviso por evento de origen (índice único): RabbitMQ puede entregar el
 * mismo evento dos veces y el aviso no se duplica. Va a un usuario o a todos
 * los que tengan ciertos roles, nunca a ambos.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceMessageId: text('source_message_id').notNull().unique(),
    type: notificationTypeEnum('type').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    data: jsonb('data').$type<Record<string, string>>().notNull().default({}),
    recipientUserId: uuid('recipient_user_id'),
    recipientRoles: roleEnum('recipient_roles').array(),
    /** Cuándo se anunció para el push; null = falta (un reintento lo hará). */
    pushedAt: timestamp('pushed_at', { withTimezone: true }),
    emailTo: text('email_to'),
    emailStatus: emailStatusEnum('email_status').notNull(),
    emailError: text('email_error'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('notifications_user_idx').on(t.recipientUserId, t.createdAt),
    index('notifications_roles_idx').using('gin', t.recipientRoles),
    check(
      'notifications_one_recipient',
      sql`(${t.recipientUserId} is null) <> (${t.recipientRoles} is null)`,
    ),
  ],
);

/** Leído es por usuario: un aviso para un rol lo lee cada quien por su cuenta. */
export const notificationReads = pgTable(
  'notification_reads',
  {
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => notifications.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.notificationId, t.userId] })],
);
