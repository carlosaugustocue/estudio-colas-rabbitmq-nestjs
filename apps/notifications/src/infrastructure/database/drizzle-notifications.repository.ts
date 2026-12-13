import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { TransactionContext } from '@bookstore/common';
import type { Actor, Notification, Pagination } from '@bookstore/contracts';
import type {
  NotificationDraft,
  NotificationsRepository,
  StoredNotification,
} from '../../domain/ports.js';
import * as schema from './schema.js';
import { notificationReads, notifications } from './schema.js';

type Db = NodePgDatabase<typeof schema>;
type Row = typeof notifications.$inferSelect;

const toNotification = (row: Row, readAt: Date | null): Notification => ({
  id: row.id,
  type: row.type,
  title: row.title,
  body: row.body,
  data: row.data,
  createdAt: row.createdAt.toISOString(),
  readAt: readAt?.toISOString() ?? null,
});

/** Lo que el actor puede ver: lo suyo o lo dirigido a su rol (`@>` usa el índice GIN). */
const visibleTo = (actor: Actor): SQL =>
  or(
    eq(notifications.recipientUserId, actor.id),
    sql`${notifications.recipientRoles} @> array[${actor.role}::role]`,
  ) as SQL;

@Injectable()
export class DrizzleNotificationsRepository implements NotificationsRepository {
  constructor(private readonly transactions: TransactionContext) {}

  /** La transacción de la unidad de trabajo en curso, o la base si no hay. */
  private get db(): Db {
    return this.transactions.db as unknown as Db;
  }

  async record(draft: NotificationDraft): Promise<StoredNotification> {
    const recipient = draft.recipient;
    const inserted = await this.db
      .insert(notifications)
      .values({
        sourceMessageId: draft.sourceMessageId,
        type: draft.type,
        title: draft.title,
        body: draft.body,
        data: draft.data,
        recipientUserId: 'userId' in recipient ? recipient.userId : null,
        recipientRoles: 'roles' in recipient ? recipient.roles : null,
        emailTo: draft.email?.to ?? null,
        emailStatus: draft.email ? 'PENDING' : 'SKIPPED',
      })
      .onConflictDoNothing({ target: notifications.sourceMessageId })
      .returning();
    const row =
      inserted[0] ??
      (
        await this.db
          .select()
          .from(notifications)
          .where(eq(notifications.sourceMessageId, draft.sourceMessageId))
      )[0];
    if (!row) {
      throw new Error(`Aviso de ${draft.sourceMessageId} no encontrado`);
    }
    return {
      notification: toNotification(row, null),
      created: inserted.length > 0,
      pushed: row.pushedAt !== null,
      emailStatus: row.emailStatus,
    };
  }

  async markPushed(id: string): Promise<void> {
    await this.db
      .update(notifications)
      .set({ pushedAt: new Date(), updatedAt: new Date() })
      .where(eq(notifications.id, id));
  }

  async markEmail(
    id: string,
    status: 'SENT' | 'FAILED',
    error: string | null,
  ): Promise<void> {
    await this.db
      .update(notifications)
      .set({ emailStatus: status, emailError: error, updatedAt: new Date() })
      .where(eq(notifications.id, id));
  }

  async list(
    actor: Actor,
    { page, pageSize }: Pagination,
    unreadOnly: boolean,
  ): Promise<{ items: Notification[]; total: number; unreadCount: number }> {
    const readJoin = and(
      eq(notificationReads.notificationId, notifications.id),
      eq(notificationReads.userId, actor.id),
    );
    const unread = isNull(notificationReads.notificationId);
    const where = unreadOnly ? and(visibleTo(actor), unread) : visibleTo(actor);

    const [rows, [totals]] = await Promise.all([
      this.db
        .select({ row: notifications, readAt: notificationReads.readAt })
        .from(notifications)
        .leftJoin(notificationReads, readJoin)
        .where(where)
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db
        .select({
          total: unreadOnly
            ? sql<number>`count(*) filter (where ${unread})::int`
            : count(),
          unreadCount: sql<number>`count(*) filter (where ${unread})::int`,
        })
        .from(notifications)
        .leftJoin(notificationReads, readJoin)
        .where(visibleTo(actor)),
    ]);
    return {
      items: rows.map((r) => toNotification(r.row, r.readAt)),
      total: totals?.total ?? 0,
      unreadCount: totals?.unreadCount ?? 0,
    };
  }

  async markRead(actor: Actor, id: string): Promise<Notification | null> {
    const [row] = await this.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.id, id), visibleTo(actor)));
    if (!row) {
      return null;
    }
    await this.db
      .insert(notificationReads)
      .values({ notificationId: id, userId: actor.id })
      .onConflictDoNothing();
    const [read] = await this.db
      .select({ readAt: notificationReads.readAt })
      .from(notificationReads)
      .where(
        and(
          eq(notificationReads.notificationId, id),
          eq(notificationReads.userId, actor.id),
        ),
      );
    return toNotification(row, read?.readAt ?? null);
  }

  async markAllRead(actor: Actor): Promise<number> {
    const result = await this.db.execute(sql`
      insert into ${notificationReads} (notification_id, user_id)
      select ${notifications.id}, ${actor.id}::uuid from ${notifications}
      where ${visibleTo(actor)}
      on conflict do nothing`);
    return result.rowCount ?? 0;
  }
}
