import { Inject, Injectable } from '@nestjs/common';
import {
  rpcFail,
  rpcOk,
  type ListNotificationsRequest,
  type MarkAllNotificationsReadRequest,
  type MarkNotificationReadRequest,
  type MessageTrace,
  type Notification,
  type NotificationPage,
  type RpcResult,
} from '@bookstore/contracts';
import {
  NOTIFICATIONS_PORTS,
  PermanentDeliveryError,
  type MailSender,
  type NotificationDraft,
  type NotificationsRepository,
  type PushPublisher,
} from './ports.js';

/**
 * Entrega un aviso por todos sus canales. Cada paso queda anotado, así un
 * reintento (la cola vuelve a entregar el evento) solo repite lo que faltó:
 * no duplica el aviso ni el push, y el correo solo se reintenta si sigue
 * pendiente.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(NOTIFICATIONS_PORTS.REPOSITORY)
    private readonly repository: NotificationsRepository,
    @Inject(NOTIFICATIONS_PORTS.PUSH) private readonly push: PushPublisher,
    @Inject(NOTIFICATIONS_PORTS.MAIL) private readonly mail: MailSender,
  ) {}

  async deliver(
    draft: NotificationDraft,
    trace: MessageTrace,
  ): Promise<string> {
    const stored = await this.repository.record(draft);
    const { id } = stored.notification;

    if (!stored.pushed) {
      await this.push.publish(stored.notification, draft.recipient, trace);
      await this.repository.markPushed(id);
    }

    if (stored.emailStatus !== 'PENDING' || !draft.email) {
      return stored.created ? 'notified' : 'duplicate';
    }
    try {
      await this.mail.send(draft.email, id);
    } catch (error: unknown) {
      if (error instanceof PermanentDeliveryError) {
        // Reintentar no lo arregla: queda anotado y el mensaje se da por procesado.
        await this.repository.markEmail(id, 'FAILED', error.message);
        return 'email-rejected';
      }
      throw error; // transitorio: la cola reintenta (1 s, 5 s, 30 s) y luego DLQ
    }
    await this.repository.markEmail(id, 'SENT', null);
    return 'notified+email';
  }

  async list(
    req: ListNotificationsRequest,
  ): Promise<RpcResult<NotificationPage>> {
    const { actor, page, pageSize, unreadOnly } = req;
    const result = await this.repository.list(
      actor,
      { page, pageSize },
      unreadOnly,
    );
    return rpcOk({ ...result, page, pageSize });
  }

  async markRead(
    req: MarkNotificationReadRequest,
  ): Promise<RpcResult<Notification>> {
    const notification = await this.repository.markRead(req.actor, req.id);
    return notification
      ? rpcOk(notification)
      : rpcFail('NOT_FOUND', 'Notificación no encontrada');
  }

  async markAllRead(
    req: MarkAllNotificationsReadRequest,
  ): Promise<RpcResult<{ marked: number }>> {
    return rpcOk({ marked: await this.repository.markAllRead(req.actor) });
  }
}
