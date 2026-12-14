import { Injectable } from '@nestjs/common';
import {
  EXCHANGES,
  USER_EVENTS,
  USER_EVENTS_SCHEMA_VERSION,
  type AccountLink,
  type AccountLinkRequestedPayload,
  type PasswordChangedPayload,
  type Role,
  type UserRegisteredPayload,
  type UserRoleChangedPayload,
} from '@bookstore/contracts';
import { OutboxPublisher } from '@bookstore/messaging';
import type {
  AccountTokenPurpose,
  AuthEventsPublisher,
  UserRecord,
} from '../../domain/ports.js';

const LINK_EVENTS: Record<AccountTokenPurpose, string> = {
  VERIFY_EMAIL: USER_EVENTS.EMAIL_VERIFICATION_REQUESTED,
  RESET_PASSWORD: USER_EVENTS.PASSWORD_RESET_REQUESTED,
};

/**
 * Eventos de auth por el outbox: se guardan en la misma transacción que el
 * usuario (o su cambio de rol) y el relay los entrega a RabbitMQ.
 */
@Injectable()
export class RabbitAuthEventsPublisher implements AuthEventsPublisher {
  constructor(private readonly publisher: OutboxPublisher) {}

  async userRegistered(
    user: UserRecord,
    verification: AccountLink,
    correlationId?: string,
  ): Promise<void> {
    const payload: UserRegisteredPayload = {
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      verification,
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

  async accountLinkRequested(
    purpose: AccountTokenPurpose,
    user: UserRecord,
    link: AccountLink,
    correlationId?: string,
  ): Promise<void> {
    const payload: AccountLinkRequestedPayload = {
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      link,
    };
    await this.publisher.publish(
      EXCHANGES.EVENTS,
      LINK_EVENTS[purpose],
      payload,
      { schemaVersion: USER_EVENTS_SCHEMA_VERSION, correlationId },
      { key: user.id },
    );
  }

  async passwordChanged(
    user: UserRecord,
    via: 'RESET' | 'CHANGE',
    correlationId?: string,
  ): Promise<void> {
    const payload: PasswordChangedPayload = {
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      via,
    };
    await this.publisher.publish(
      EXCHANGES.EVENTS,
      USER_EVENTS.PASSWORD_CHANGED,
      payload,
      { schemaVersion: USER_EVENTS_SCHEMA_VERSION, correlationId },
      { key: user.id },
    );
  }
}
