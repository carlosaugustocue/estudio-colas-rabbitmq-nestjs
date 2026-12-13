import { describe, expect, it, vi } from 'vitest';
import type { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import {
  NonRetryableMessageError,
  type Outbox,
  type OutboxMessage,
} from '@nestjs/outbox';
import { TransactionContext, type Database } from '@bookstore/common';
import { MessageNotPublishedError } from '../event-publisher.service.js';
import {
  DEFAULT_EXCHANGE,
  OUTBOX_HEADERS,
  fromOutboxMessage,
  toOutboxMessage,
} from './outbox-message.js';
import {
  OutboxPublisher,
  OutboxTransactionRequiredError,
} from './outbox-publisher.service.js';
import { RabbitOutboxTransport } from './rabbit-outbox.transport.js';

const metadata = {
  messageId: '0190a6e2-0000-7000-8000-000000000001',
  correlationId: 'corr-1',
  producer: 'catalog' as const,
  occurredAt: '2026-12-13T10:00:00.000Z',
  schemaVersion: 1,
};

/** Lo que el store devuelve al relay: la entrada de add() más sus campos de control. */
const stored = (overrides: Partial<OutboxMessage> = {}): OutboxMessage => {
  const draft = toOutboxMessage({
    exchange: 'bookstore.events',
    routingKey: 'book.created',
    payload: { bookId: 'b-1' },
    metadata,
    key: 'b-1',
  });
  return {
    id: draft.id!,
    topic: draft.topic,
    payload: draft.payload,
    headers: draft.headers!,
    key: draft.key ?? null,
    createdAt: 0,
    availableAt: 0,
    attempts: 0,
    lastError: null,
    ...overrides,
  };
};

describe('mensaje del outbox', () => {
  it('ida y vuelta: conserva exchange, routing key, payload y metadatos', () => {
    const message = stored();
    expect(message.id).toBe(metadata.messageId);
    expect(message.key).toBe('b-1');
    expect(fromOutboxMessage(message)).toEqual({
      exchange: 'bookstore.events',
      routingKey: 'book.created',
      payload: { bookId: 'b-1' },
      metadata,
    });
  });
});

function transactionalContext() {
  const root = {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ tx: true }),
  };
  return new TransactionContext(root as unknown as Database);
}

describe('OutboxPublisher', () => {
  /** Outbox falso: los espías van aparte para no tomar métodos sueltos. */
  const fakeOutbox = () => {
    const add = vi.fn(async (_tx: unknown, _messages: unknown[]) => undefined);
    const notify = vi.fn();
    return { box: { add, notify } as unknown as Outbox, add, notify };
  };

  it('fuera de una transacción se niega: el evento quedaría sin su cambio', async () => {
    const publisher = new OutboxPublisher(
      fakeOutbox().box,
      transactionalContext(),
      'catalog',
    );
    await expect(
      publisher.publish(
        'bookstore.events',
        'book.created',
        {},
        { schemaVersion: 1 },
      ),
    ).rejects.toBeInstanceOf(OutboxTransactionRequiredError);
  });

  it('escribe en la transacción en curso y despierta al relay tras el commit', async () => {
    const { box, add, notify } = fakeOutbox();
    const tx = transactionalContext();
    const publisher = new OutboxPublisher(box, tx, 'catalog');

    await tx.run(async () => {
      const meta = await publisher.publish(
        'bookstore.events',
        'book.created',
        { bookId: 'b-1' },
        { schemaVersion: 1, correlationId: 'corr-9' },
        { key: 'b-1' },
      );
      expect(meta.correlationId).toBe('corr-9');
      expect(notify).not.toHaveBeenCalled();
    });

    expect(add).toHaveBeenCalledTimes(1);
    const [txArg, [message]] = add.mock.calls[0] as [unknown, [OutboxMessage]];
    expect(txArg).toEqual({ tx: true });
    expect(message.topic).toBe('book.created');
    expect(message.key).toBe('b-1');
    expect(message.headers[OUTBOX_HEADERS.EXCHANGE]).toBe('bookstore.events');
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('si la transacción se revierte, no despierta al relay', async () => {
    const { box, notify } = fakeOutbox();
    const tx = transactionalContext();
    const publisher = new OutboxPublisher(box, tx, 'catalog');
    await expect(
      tx.run(async () => {
        await publisher.publish(
          'bookstore.events',
          'book.created',
          {},
          { schemaVersion: 1 },
        );
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('RabbitOutboxTransport', () => {
  const fakeAmqp = (accepted: boolean) => {
    const publish = vi.fn(async () => accepted);
    return { connection: { publish } as unknown as AmqpConnection, publish };
  };

  it('publica con el mismo messageId y los metadatos originales', async () => {
    const { connection, publish } = fakeAmqp(true);
    await new RabbitOutboxTransport(connection).publish(stored());
    expect(publish).toHaveBeenCalledWith(
      'bookstore.events',
      'book.created',
      { bookId: 'b-1' },
      expect.objectContaining({
        messageId: metadata.messageId,
        correlationId: 'corr-1',
        appId: 'catalog',
        persistent: true,
      }),
    );
  });

  it('si RabbitMQ no acepta, falla para que el relay reintente', async () => {
    await expect(
      new RabbitOutboxTransport(fakeAmqp(false).connection).publish(stored()),
    ).rejects.toBeInstanceOf(MessageNotPublishedError);
  });

  it('un temporizador va al exchange por defecto con su caducidad', async () => {
    const { connection, publish } = fakeAmqp(true);
    const timer = toOutboxMessage({
      exchange: DEFAULT_EXCHANGE,
      routingKey: 'orders.payment-deadline-timers.900000ms',
      payload: { orderId: 'o-1' },
      metadata,
      expirationMs: 900_000,
    });
    await new RabbitOutboxTransport(connection).publish({
      ...stored(),
      topic: timer.topic,
      payload: timer.payload,
      headers: timer.headers!,
    });
    expect(publish).toHaveBeenCalledWith(
      '',
      'orders.payment-deadline-timers.900000ms',
      { orderId: 'o-1' },
      expect.objectContaining({ expiration: '900000' }),
    );
  });

  it('un mensaje sin exchange no se reintenta: va a dead letters', async () => {
    const broken = stored({ headers: {} });
    await expect(
      new RabbitOutboxTransport(fakeAmqp(true).connection).publish(broken),
    ).rejects.toBeInstanceOf(NonRetryableMessageError);
  });
});
