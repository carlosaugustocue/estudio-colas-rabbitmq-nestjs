import { Injectable } from '@nestjs/common';
import {
  EXCHANGES,
  USER_EVENTS,
  USER_EVENTS_SCHEMA_VERSION,
  type Role,
  type UserRegisteredPayload,
  type UserRoleChangedPayload,
} from '@bookstore/contracts';
import { EventPublisher } from '@bookstore/messaging';
import type { AuthEventsPublisher, UserRecord } from '../../domain/ports.js';

/**
 * Publica los eventos de auth. Nota: se publica después de guardar en la BD;
 * si RabbitMQ falla justo entre medio, el evento se pierde. El patrón Outbox
 * (fase 7) cierra ese hueco.
 */
@Injectable()
export class RabbitAuthEventsPublisher implements AuthEventsPublisher {
  constructor(private readonly publisher: EventPublisher) {}

  async userRegistered(
    user: UserRecord,
    correlationId?: string,
  ): Promise<void> {
    const payload: UserRegisteredPayload = {
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
    };
    await this.publisher.publish(
      EXCHANGES.EVENTS,
      USER_EVENTS.REGISTERED,
      payload,
      {
        schemaVersion: USER_EVENTS_SCHEMA_VERSION,
        correlationId,
      },
    );
  }

  async roleChanged(
    change: {
      userId: string;
      previousRole: Role;
      newRole: Role;
      changedBy: string;
    },
    correlationId?: string,
  ): Promise<void> {
    const payload: UserRoleChangedPayload = change;
    await this.publisher.publish(
      EXCHANGES.EVENTS,
      USER_EVENTS.ROLE_CHANGED,
      payload,
      {
        schemaVersion: USER_EVENTS_SCHEMA_VERSION,
        correlationId,
      },
    );
  }
}
