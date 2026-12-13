import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  PAYMENT_EVENTS,
  STOCK_EVENTS,
  paymentRefundFailedSchema,
  stockLowSchema,
} from '@bookstore/contracts';
import {
  MessageConsumer,
  quorumQueueWithDeadLetter,
  traceFrom,
} from '@bookstore/messaging';
import { refundFailed, stockLow } from '../../domain/content.js';
import { NotificationsService } from '../../domain/notifications.service.js';
import type { NotificationsEnv } from '../../config/notifications.env.js';

export const NOTIFICATIONS_OPS_ALERTS_QUEUE = 'notifications.ops-alerts';

/** Alertas para el equipo: stock bajo (ADMIN y bodega) y devoluciones fallidas (ADMIN). */
@Injectable()
export class OpsAlertsConsumer {
  private readonly logger = new Logger(OpsAlertsConsumer.name);
  private readonly opsEmail: string | null;

  constructor(
    private readonly consumer: MessageConsumer,
    private readonly notifications: NotificationsService,
    config: ConfigService<NotificationsEnv, true>,
  ) {
    this.opsEmail =
      config.get('NOTIFICATIONS_OPS_EMAIL', { infer: true }) ?? null;
  }

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: [STOCK_EVENTS.LOW, PAYMENT_EVENTS.REFUND_FAILED],
    queue: NOTIFICATIONS_OPS_ALERTS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(NOTIFICATIONS_OPS_ALERTS_QUEUE),
  })
  handle(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    const base = {
      logger: this.logger,
      queue: NOTIFICATIONS_OPS_ALERTS_QUEUE,
      message: msg,
      payload,
    };
    if (msg.fields.routingKey === STOCK_EVENTS.LOW) {
      return this.consumer.consume({
        ...base,
        schema: stockLowSchema,
        handler: (stock, meta) =>
          this.notifications.deliver(
            {
              ...stockLow(stock, this.opsEmail),
              sourceMessageId: meta.messageId,
            },
            traceFrom(meta),
          ),
      });
    }
    return this.consumer.consume({
      ...base,
      schema: paymentRefundFailedSchema,
      handler: (refund, meta) =>
        this.notifications.deliver(
          {
            ...refundFailed(refund, this.opsEmail),
            sourceMessageId: meta.messageId,
          },
          traceFrom(meta),
        ),
    });
  }
}
