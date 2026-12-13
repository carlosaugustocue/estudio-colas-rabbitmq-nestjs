import { Injectable } from '@nestjs/common';
import {
  EXCHANGES,
  NOTIFICATION_EVENTS,
  NOTIFICATION_EVENTS_SCHEMA_VERSION,
  type MessageTrace,
  type Notification,
  type NotificationCreatedPayload,
  type Recipient,
} from '@bookstore/contracts';
import { OutboxPublisher } from '@bookstore/messaging';
import type { PushPublisher } from '../../domain/ports.js';

/** Anuncia el aviso por el outbox; cada instancia del gateway lo empuja a sus WebSockets. */
@Injectable()
export class RabbitPushPublisher implements PushPublisher {
  constructor(private readonly publisher: OutboxPublisher) {}

  async publish(
    notification: Notification,
    recipient: Recipient,
    trace: MessageTrace,
  ): Promise<void> {
    const payload: NotificationCreatedPayload = { notification, recipient };
    await this.publisher.publish(
      EXCHANGES.EVENTS,
      NOTIFICATION_EVENTS.CREATED,
      payload,
      { schemaVersion: NOTIFICATION_EVENTS_SCHEMA_VERSION, ...trace },
    );
  }
}
