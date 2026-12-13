import { randomUUID } from 'node:crypto';
import type {
  Actor,
  MessageTrace,
  Notification,
  Pagination,
  Recipient,
} from '@bookstore/contracts';
import type {
  EmailDraft,
  EmailStatus,
  MailSender,
  NotificationDraft,
  NotificationsRepository,
  PushPublisher,
  StoredNotification,
} from '../ports.js';

interface Row {
  notification: Notification;
  sourceMessageId: string;
  recipient: Recipient;
  pushed: boolean;
  emailStatus: EmailStatus;
  emailError: string | null;
  reads: Map<string, string>;
}

const visibleTo = (actor: Actor, recipient: Recipient): boolean =>
  'userId' in recipient
    ? recipient.userId === actor.id
    : recipient.roles.includes(actor.role);

export class InMemoryNotifications implements NotificationsRepository {
  readonly rows: Row[] = [];
  private clock = Date.parse('2026-01-01T00:00:00Z');

  record(draft: NotificationDraft): Promise<StoredNotification> {
    const existing = this.rows.find(
      (r) => r.sourceMessageId === draft.sourceMessageId,
    );
    if (existing) {
      return Promise.resolve(this.stored(existing, false));
    }
    this.clock += 1000;
    const row: Row = {
      notification: {
        id: randomUUID(),
        type: draft.type,
        title: draft.title,
        body: draft.body,
        data: { ...draft.data },
        createdAt: new Date(this.clock).toISOString(),
        readAt: null,
      },
      sourceMessageId: draft.sourceMessageId,
      recipient: draft.recipient,
      pushed: false,
      emailStatus: draft.email ? 'PENDING' : 'SKIPPED',
      emailError: null,
      reads: new Map(),
    };
    this.rows.push(row);
    return Promise.resolve(this.stored(row, true));
  }

  markPushed(id: string): Promise<void> {
    this.byId(id).pushed = true;
    return Promise.resolve();
  }

  markEmail(
    id: string,
    status: 'SENT' | 'FAILED',
    error: string | null,
  ): Promise<void> {
    const row = this.byId(id);
    row.emailStatus = status;
    row.emailError = error;
    return Promise.resolve();
  }

  list(actor: Actor, { page, pageSize }: Pagination, unreadOnly: boolean) {
    const visible = this.rows
      .filter((r) => visibleTo(actor, r.recipient))
      .map((r) => this.view(r, actor))
      .reverse();
    const filtered = unreadOnly ? visible.filter((n) => !n.readAt) : visible;
    return Promise.resolve({
      items: filtered.slice((page - 1) * pageSize, page * pageSize),
      total: filtered.length,
      unreadCount: visible.filter((n) => !n.readAt).length,
    });
  }

  markRead(actor: Actor, id: string): Promise<Notification | null> {
    const row = this.rows.find((r) => r.notification.id === id);
    if (!row || !visibleTo(actor, row.recipient)) {
      return Promise.resolve(null);
    }
    if (!row.reads.has(actor.id)) {
      row.reads.set(actor.id, new Date(this.clock).toISOString());
    }
    return Promise.resolve(this.view(row, actor));
  }

  markAllRead(actor: Actor): Promise<number> {
    let marked = 0;
    for (const row of this.rows) {
      if (visibleTo(actor, row.recipient) && !row.reads.has(actor.id)) {
        row.reads.set(actor.id, new Date(this.clock).toISOString());
        marked += 1;
      }
    }
    return Promise.resolve(marked);
  }

  byId(id: string): Row {
    const row = this.rows.find((r) => r.notification.id === id);
    if (!row) throw new Error(`no existe ${id}`);
    return row;
  }

  private view(row: Row, actor: Actor): Notification {
    return { ...row.notification, readAt: row.reads.get(actor.id) ?? null };
  }

  private stored(row: Row, created: boolean): StoredNotification {
    return {
      notification: row.notification,
      created,
      pushed: row.pushed,
      emailStatus: row.emailStatus,
    };
  }
}

export class FakePush implements PushPublisher {
  readonly published: {
    notification: Notification;
    recipient: Recipient;
    trace: MessageTrace;
  }[] = [];
  failNext: Error | null = null;

  publish(
    notification: Notification,
    recipient: Recipient,
    trace: MessageTrace,
  ): Promise<void> {
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      return Promise.reject(error);
    }
    this.published.push({ notification, recipient, trace });
    return Promise.resolve();
  }
}

export class FakeMail implements MailSender {
  readonly sent: { email: EmailDraft; idempotencyKey: string }[] = [];
  failNext: Error | null = null;

  send(email: EmailDraft, idempotencyKey: string): Promise<void> {
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      return Promise.reject(error);
    }
    this.sent.push({ email, idempotencyKey });
    return Promise.resolve();
  }
}
