import { Injectable } from '@nestjs/common';
import {
  EXCHANGES,
  SAGA_EVENTS_SCHEMA_VERSION,
  type MessageTrace,
} from '@bookstore/contracts';
import { OutboxPublisher } from '@bookstore/messaging';
import type { InventoryEventsPublisher } from '../../domain/ports.js';

/** Los eventos de un mismo pedido (o, en las alertas, del mismo libro) salen en orden. */
const orderingKey = (payload: object): string | undefined => {
  const { orderId, bookId } = payload as {
    orderId?: unknown;
    bookId?: unknown;
  };
  if (typeof orderId === 'string') return orderId;
  return typeof bookId === 'string' ? bookId : undefined;
};

/**
 * Publica por el outbox los eventos de inventory en bookstore.events: stock.low y las
 * respuestas a la saga (stock.reserved, stock.reservation-failed…).
 * Todos los contratos de inventory están en su versión 1.
 */
@Injectable()
export class RabbitInventoryEventsPublisher implements InventoryEventsPublisher {
  constructor(private readonly publisher: OutboxPublisher) {}

  async publish(
    event: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void> {
    await this.publisher.publish(
      EXCHANGES.EVENTS,
      event,
      payload,
      { schemaVersion: SAGA_EVENTS_SCHEMA_VERSION, ...trace },
      { key: orderingKey(payload) },
    );
  }
}
