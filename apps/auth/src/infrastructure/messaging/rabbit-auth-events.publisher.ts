import { Injectable } from '@nestjs/common';
import {
  EXCHANGES,
  USER_EVENTS,
  USER_EVENTS_SCHEMA_VERSION,
  type Role,
  type UserRegisteredPayload,
  type UserRoleChangedPayload,
} from '@bookstore/contracts';
import { OutboxPublisher } from '@bookstore/messaging';
import type { AuthEventsPublisher, UserRecord } from '../../domain/ports.js';

/**
 * Eventos de auth por el outbox: se guardan en la misma transacción que el
 * usuario (o su cambio de rol) y el relay los entrega a RabbitMQ.
 */
@Injectable()
export class RabbitAuthEventsPublisher implements AuthEventsPublisher {
  constructor(private readonly publisher: OutboxPublisher) {}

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
      { key: user.id },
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
      { key: change.userId },
    );
  }
}
