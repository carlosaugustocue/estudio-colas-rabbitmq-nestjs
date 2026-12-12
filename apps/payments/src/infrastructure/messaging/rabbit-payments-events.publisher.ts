import { Injectable } from '@nestjs/common';
import {
  EXCHANGES,
  SAGA_EVENTS_SCHEMA_VERSION,
  type MessageTrace,
} from '@bookstore/contracts';
import { EventPublisher } from '@bookstore/messaging';
import type { PaymentsEventsPublisher } from '../../domain/ports.js';

/** Publica payment.succeeded / payment.failed en bookstore.events. */
@Injectable()
export class RabbitPaymentsEventsPublisher implements PaymentsEventsPublisher {
  constructor(private readonly publisher: EventPublisher) {}

  async publish(
    event: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void> {
    await this.publisher.publish(EXCHANGES.EVENTS, event, payload, {
      schemaVersion: SAGA_EVENTS_SCHEMA_VERSION,
      ...trace,
    });
  }
}
