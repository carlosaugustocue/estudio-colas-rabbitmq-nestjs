import { Injectable, Logger } from '@nestjs/common';
import { RabbitRPC } from '@golevelup/nestjs-rabbitmq';
import {
  NOTIFICATIONS_RPC,
  listNotificationsRequestSchema,
  markAllNotificationsReadRequestSchema,
  markNotificationReadRequestSchema,
  type Notification,
  type NotificationPage,
  type RpcResult,
} from '@bookstore/contracts';
import { handleRpc, rpcSubscription } from '@bookstore/messaging';
import { NotificationsService } from '../../domain/notifications.service.js';

/** La bandeja de cada usuario, por RPC desde el gateway. Vuelve a validar cada petición. */
@Injectable()
export class NotificationsRpcHandlers {
  private readonly logger = new Logger(NotificationsRpcHandlers.name);

  constructor(private readonly notifications: NotificationsService) {}

  @RabbitRPC(rpcSubscription(NOTIFICATIONS_RPC.LIST))
  list(payload: unknown): Promise<RpcResult<NotificationPage>> {
    return handleRpc(
      this.logger,
      NOTIFICATIONS_RPC.LIST,
      listNotificationsRequestSchema,
      payload,
      (req) => this.notifications.list(req),
    );
  }

  @RabbitRPC(rpcSubscription(NOTIFICATIONS_RPC.MARK_READ))
  markRead(payload: unknown): Promise<RpcResult<Notification>> {
    return handleRpc(
      this.logger,
      NOTIFICATIONS_RPC.MARK_READ,
      markNotificationReadRequestSchema,
      payload,
      (req) => this.notifications.markRead(req),
    );
  }

  @RabbitRPC(rpcSubscription(NOTIFICATIONS_RPC.MARK_ALL_READ))
  markAllRead(payload: unknown): Promise<RpcResult<{ marked: number }>> {
    return handleRpc(
      this.logger,
      NOTIFICATIONS_RPC.MARK_ALL_READ,
      markAllNotificationsReadRequestSchema,
      payload,
      (req) => this.notifications.markAllRead(req),
    );
  }
}
