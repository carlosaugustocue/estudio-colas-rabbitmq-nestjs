import { Injectable } from '@nestjs/common';
import {
  EXCHANGES,
  SAGA_COMMANDS_SCHEMA_VERSION,
  SAGA_EVENTS_SCHEMA_VERSION,
  type MessageTrace,
} from '@bookstore/contracts';
import { EventPublisher } from '@bookstore/messaging';
import type { SagaMessenger } from '../../domain/ports.js';

/** Comandos por bookstore.commands (direct) y eventos por bookstore.events (topic). */
@Injectable()
export class RabbitSagaMessenger implements SagaMessenger {
  constructor(private readonly publisher: EventPublisher) {}

  async command(
    routingKey: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void> {
    await this.publisher.publish(EXCHANGES.COMMANDS, routingKey, payload, {
      schemaVersion: SAGA_COMMANDS_SCHEMA_VERSION,
      ...trace,
    });
  }

  async event(
    routingKey: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void> {
    await this.publisher.publish(EXCHANGES.EVENTS, routingKey, payload, {
      schemaVersion: SAGA_EVENTS_SCHEMA_VERSION,
      ...trace,
    });
  }
}
