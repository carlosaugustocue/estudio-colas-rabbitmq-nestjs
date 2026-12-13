import { Injectable } from '@nestjs/common';
import {
  EXCHANGES,
  SAGA_EVENTS_SCHEMA_VERSION,
  type MessageTrace,
} from '@bookstore/contracts';
import { OutboxPublisher } from '@bookstore/messaging';
import type { PaymentsEventsPublisher } from '../../domain/ports.js';

/** Publica payment.succeeded / payment.failed en bookstore.events. */
@Injectable()
export class RabbitPaymentsEventsPublisher implements PaymentsEventsPublisher {
  constructor(private readonly publisher: OutboxPublisher) {}

  async publish(
    event: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void> {
    // Los eventos de un mismo pedido salen en orden (cobrado antes que devuelto).
    const { orderId } = payload as { orderId?: unknown };
    await this.publisher.publish(
      EXCHANGES.EVENTS,
      event,
      payload,
      { schemaVersion: SAGA_EVENTS_SCHEMA_VERSION, ...trace },
      { key: typeof orderId === 'string' ? orderId : undefined },
    );
  }
}
