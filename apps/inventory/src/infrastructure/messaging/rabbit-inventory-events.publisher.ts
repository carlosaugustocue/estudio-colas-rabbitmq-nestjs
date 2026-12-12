import { Injectable } from '@nestjs/common';
import {
  EXCHANGES,
  STOCK_EVENTS,
  STOCK_EVENTS_SCHEMA_VERSION,
  type StockLowPayload,
} from '@bookstore/contracts';
import { EventPublisher } from '@bookstore/messaging';
import type { InventoryEventsPublisher } from '../../domain/ports.js';

/** Publica los eventos de inventory. En la fase 6, notifications convierte stock.low en una alerta push. */
@Injectable()
export class RabbitInventoryEventsPublisher implements InventoryEventsPublisher {
  constructor(private readonly publisher: EventPublisher) {}

  async stockLow(
    payload: StockLowPayload,
    correlationId?: string,
  ): Promise<void> {
    await this.publisher.publish(EXCHANGES.EVENTS, STOCK_EVENTS.LOW, payload, {
      schemaVersion: STOCK_EVENTS_SCHEMA_VERSION,
      correlationId,
    });
  }
}
