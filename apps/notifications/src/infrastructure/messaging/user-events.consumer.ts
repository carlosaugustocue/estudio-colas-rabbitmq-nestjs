import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  USER_EVENTS,
  userRegisteredSchema,
} from '@bookstore/contracts';
import {
  MessageConsumer,
  quorumQueueWithDeadLetter,
  traceFrom,
} from '@bookstore/messaging';
import { welcome } from '../../domain/content.js';
import { NotificationsService } from '../../domain/notifications.service.js';

export const NOTIFICATIONS_USER_EVENTS_QUEUE = 'notifications.user-events';

/** Usuario nuevo → aviso y correo de bienvenida. */
@Injectable()
export class UserEventsConsumer {
  private readonly logger = new Logger(UserEventsConsumer.name);

  constructor(
    private readonly consumer: MessageConsumer,
    private readonly notifications: NotificationsService,
  ) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: USER_EVENTS.REGISTERED,
    queue: NOTIFICATIONS_USER_EVENTS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(NOTIFICATIONS_USER_EVENTS_QUEUE),
  })
  handle(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    return this.consumer.consume({
      logger: this.logger,
      queue: NOTIFICATIONS_USER_EVENTS_QUEUE,
      message: msg,
      schema: userRegisteredSchema,
      payload,
      handler: (user, meta) =>
        this.notifications.deliver(
          { ...welcome(user), sourceMessageId: meta.messageId },
          traceFrom(meta),
        ),
    });
  }
}
