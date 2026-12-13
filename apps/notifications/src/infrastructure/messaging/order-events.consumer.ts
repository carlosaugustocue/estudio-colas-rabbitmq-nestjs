import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  ORDER_EVENTS,
  orderEventSchema,
} from '@bookstore/contracts';
import {
  MessageConsumer,
  quorumQueueWithDeadLetter,
  traceFrom,
} from '@bookstore/messaging';
import { orderUpdate } from '../../domain/content.js';
import { NotificationsService } from '../../domain/notifications.service.js';

export const NOTIFICATIONS_ORDER_EVENTS_QUEUE = 'notifications.order-events';

/**
 * Coreografía otra vez: orders anuncia cada cambio del pedido y notifications
 * decide cómo avisarle al cliente. orders no sabe que notifications existe.
 */
@Injectable()
export class OrderEventsConsumer {
  private readonly logger = new Logger(OrderEventsConsumer.name);

  constructor(
    private readonly consumer: MessageConsumer,
    private readonly notifications: NotificationsService,
  ) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: Object.values(ORDER_EVENTS),
    queue: NOTIFICATIONS_ORDER_EVENTS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(NOTIFICATIONS_ORDER_EVENTS_QUEUE),
  })
  handle(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    const event = msg.fields.routingKey;
    return this.consumer.consume({
      logger: this.logger,
      queue: NOTIFICATIONS_ORDER_EVENTS_QUEUE,
      message: msg,
      schema: orderEventSchema,
      payload,
      handler: async (order, meta) => {
        const content = orderUpdate(event, order);
        if (!content) {
          return 'ignored';
        }
        return this.notifications.deliver(
          { ...content, sourceMessageId: meta.messageId },
          traceFrom(meta),
        );
      },
    });
  }
}
