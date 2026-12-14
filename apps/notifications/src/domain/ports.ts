import type {
  Actor,
  MessageTrace,
  Notification,
  NotificationType,
  Pagination,
  Recipient,
} from '@bookstore/contracts';

/** Un correo descrito sin HTML: el adaptador de correo lo maqueta (y escapa cada valor). */
export interface EmailDraft {
  to: string;
  subject: string;
  heading: string;
  paragraphs: string[];
  /** Botón con un enlace (confirmar email, restablecer contraseña). */
  action?: { label: string; url: string };
}

/** Lo que un evento produce: un aviso en la bandeja (y push) y, si aplica, un correo. */
export interface NotificationContent {
  type: NotificationType;
  title: string;
  body: string;
  data: Record<string, string>;
  recipient: Recipient;
  email: EmailDraft | null;
}

export interface NotificationDraft extends NotificationContent {
  /** El mensaje que la originó: un evento repetido no crea otro aviso. */
  sourceMessageId: string;
}

export const EMAIL_STATUSES = ['PENDING', 'SENT', 'FAILED', 'SKIPPED'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

export interface StoredNotification {
  notification: Notification;
  created: boolean;
  pushed: boolean;
  emailStatus: EmailStatus;
}

export interface NotificationsRepository {
  /** Guarda el aviso (una sola vez por mensaje de origen) y devuelve cómo quedó. */
  record(draft: NotificationDraft): Promise<StoredNotification>;
  markPushed(id: string): Promise<void>;
  markEmail(
    id: string,
    status: 'SENT' | 'FAILED',
    error: string | null,
  ): Promise<void>;
  /** Los avisos que el actor puede ver (suyos o de su rol), los más nuevos primero. */
  list(
    actor: Actor,
    pagination: Pagination,
    unreadOnly: boolean,
  ): Promise<{ items: Notification[]; total: number; unreadCount: number }>;
  /** null si no existe o el actor no puede verlo. */
  markRead(actor: Actor, id: string): Promise<Notification | null>;
  markAllRead(actor: Actor): Promise<number>;
}

/** Anuncia el aviso nuevo para que los gateways lo empujen a los WebSockets. */
export interface PushPublisher {
  publish(
    notification: Notification,
    recipient: Recipient,
    trace: MessageTrace,
  ): Promise<void>;
}

export interface MailSender {
  /** Lanza PermanentDeliveryError si reintentar no sirve; otro error = transitorio. */
  send(email: EmailDraft, idempotencyKey: string): Promise<void>;
}

/** El servidor rechazó el correo para siempre (ej. 550 buzón inexistente): no se reintenta. */
export class PermanentDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentDeliveryError';
  }
}

export const NOTIFICATIONS_PORTS = {
  REPOSITORY: Symbol('NotificationsRepository'),
  PUSH: Symbol('PushPublisher'),
  MAIL: Symbol('MailSender'),
} as const;
