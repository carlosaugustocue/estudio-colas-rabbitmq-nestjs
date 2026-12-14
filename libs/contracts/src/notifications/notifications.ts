import { z } from 'zod';
import { ROLES, type Role } from '../auth/roles.js';
import {
  actorSchema,
  paginationSchema,
  type Page,
} from '../common/common.schemas.js';

export const NOTIFICATION_TYPES = [
  'WELCOME',
  'EMAIL_VERIFICATION',
  'PASSWORD_RESET',
  'PASSWORD_CHANGED',
  'ORDER_PLACED',
  'ORDER_CONFIRMED',
  'ORDER_PAYMENT_FAILED',
  'ORDER_REJECTED',
  'ORDER_EXPIRED',
  'ORDER_CANCELLED',
  'ORDER_PREPARING',
  'ORDER_SHIPPED',
  'ORDER_DELIVERED',
  'STOCK_LOW',
  'REFUND_FAILED',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Lo que ve el usuario en su bandeja y lo que le llega por push. */
export const notificationSchema = z.object({
  id: z.uuid(),
  type: z.enum(NOTIFICATION_TYPES),
  title: z.string(),
  body: z.string(),
  /** Referencias para que la interfaz enlace (orderId, bookId). Nunca datos sensibles. */
  data: z.record(z.string(), z.string()),
  createdAt: z.iso.datetime(),
  readAt: z.iso.datetime().nullable(),
});

export type Notification = z.infer<typeof notificationSchema>;

/** A quién va: un usuario concreto o todos los que tengan alguno de estos roles. */
export const recipientSchema = z.union([
  z.object({ userId: z.uuid() }),
  z.object({ roles: z.array(z.enum(ROLES)).min(1) }),
]);

export type Recipient = { userId: string } | { roles: Role[] };

export const NOTIFICATION_EVENTS = {
  /** notifications la guardó; los gateways la empujan a los WebSockets conectados. */
  CREATED: 'notification.created',
} as const;

export const notificationCreatedSchema = z.object({
  notification: notificationSchema,
  recipient: recipientSchema,
});

export type NotificationCreatedPayload = z.infer<
  typeof notificationCreatedSchema
>;

export const NOTIFICATION_EVENTS_SCHEMA_VERSION = 1;

export const NOTIFICATIONS_RPC = {
  LIST: 'notifications.list',
  MARK_READ: 'notifications.mark-read',
  MARK_ALL_READ: 'notifications.mark-all-read',
} as const;

export const listNotificationsRequestSchema = paginationSchema.extend({
  actor: actorSchema,
  unreadOnly: z.boolean().default(false),
});

export const markNotificationReadRequestSchema = z.object({
  actor: actorSchema,
  id: z.uuid(),
});

export const markAllNotificationsReadRequestSchema = z.object({
  actor: actorSchema,
});

export type ListNotificationsRequest = z.infer<
  typeof listNotificationsRequestSchema
>;
export type MarkNotificationReadRequest = z.infer<
  typeof markNotificationReadRequestSchema
>;
export type MarkAllNotificationsReadRequest = z.infer<
  typeof markAllNotificationsReadRequestSchema
>;

export interface NotificationPage extends Page<Notification> {
  unreadCount: number;
}

/** Mensajes del WebSocket de push (`/api/ws`), en el formato `{ event, data }`. */
export const PUSH_EVENTS = {
  /** Cliente → servidor: `{ token }` (access token). Primero que todo, y otra vez antes de que venza. */
  AUTH: 'auth',
  /** Servidor → cliente: autenticado; `{ expiresAt }`. */
  READY: 'ready',
  /** Servidor → cliente: una notificación nueva. */
  NOTIFICATION: 'notification',
} as const;
