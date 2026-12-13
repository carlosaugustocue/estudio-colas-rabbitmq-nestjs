import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  EXCHANGES,
  SAGA_COMMANDS_SCHEMA_VERSION,
  SAGA_EVENTS_SCHEMA_VERSION,
  type MessageTrace,
} from '@bookstore/contracts';
import { OutboxPublisher, timerQueueName } from '@bookstore/messaging';
import type { SagaMessenger } from '../../domain/ports.js';

/**
 * Plazos de pago: el temporizador espera en la primera cola (sin
 * consumidores) y al vencer RabbitMQ lo pasa a la segunda, que consume la saga.
 */
export const PAYMENT_DEADLINE_TIMERS_QUEUE = 'orders.payment-deadline-timers';
export const PAYMENT_DEADLINES_QUEUE = 'orders.payment-deadlines';
export const PAYMENT_DEADLINE_SCHEMA_VERSION = 1;

/** Los mensajes de un mismo pedido salen en el orden en que la saga los decidió. */
const orderKey = (payload: object): string | undefined => {
  const { orderId } = payload as { orderId?: unknown };
  return typeof orderId === 'string' ? orderId : undefined;
};

/** Por el outbox: comandos por bookstore.commands (direct) y eventos por bookstore.events (topic). */
@Injectable()
export class RabbitSagaMessenger implements SagaMessenger {
  private readonly paymentTimeoutMs: number;
  private readonly deadlineTimersQueue: string;

  constructor(
    private readonly publisher: OutboxPublisher,
    config: ConfigService,
  ) {
    this.paymentTimeoutMs =
      config.getOrThrow<number>('ORDERS_PAYMENT_TIMEOUT_SECONDS') * 1000;
    // Una cola por plazo: ver timerQueueName.
    this.deadlineTimersQueue = timerQueueName(
      PAYMENT_DEADLINE_TIMERS_QUEUE,
      this.paymentTimeoutMs,
    );
  }

  async schedulePaymentDeadline(
    orderId: string,
    trace: MessageTrace,
  ): Promise<void> {
    await this.publisher.publishDelayed(
      this.deadlineTimersQueue,
      { orderId },
      this.paymentTimeoutMs,
      { schemaVersion: PAYMENT_DEADLINE_SCHEMA_VERSION, ...trace },
      { key: orderId },
    );
  }

  async command(
    routingKey: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void> {
    await this.publisher.publish(
      EXCHANGES.COMMANDS,
      routingKey,
      payload,
      { schemaVersion: SAGA_COMMANDS_SCHEMA_VERSION, ...trace },
      { key: orderKey(payload) },
    );
  }

  async event(
    routingKey: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void> {
    await this.publisher.publish(
      EXCHANGES.EVENTS,
      routingKey,
      payload,
      { schemaVersion: SAGA_EVENTS_SCHEMA_VERSION, ...trace },
      { key: orderKey(payload) },
    );
  }
}
