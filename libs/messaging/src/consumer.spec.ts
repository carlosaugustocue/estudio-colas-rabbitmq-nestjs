import { Logger } from '@nestjs/common';
import { Nack, type AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import { z } from 'zod';
import { MessageConsumer, traceFrom } from './consumer.js';
import {
  RETRY_ATTEMPT_HEADER,
  decideOnFailure,
  deliveryOf,
  retryQueueName,
} from './retry-policy.js';

const logger = new Logger('test');
const schema = z.object({ n: z.number() });
const QUEUE = 'orders.saga';

const message = (
  props: Record<string, unknown> = {},
  headers: Record<string, unknown> = {},
): ConsumeMessage =>
  ({
    content: Buffer.from('{"n":1}'),
    fields: { routingKey: 'x.y', redelivered: false },
    properties: {
      messageId: 'm-1',
      correlationId: 'c-1',
      appId: 'catalog',
      headers,
      ...props,
    },
  }) as unknown as ConsumeMessage;

function setup(publish = vi.fn().mockResolvedValue(true)) {
  const consumer = new MessageConsumer({
    publish,
  } as unknown as AmqpConnection);
  return { consumer, publish };
}

const consume = (
  consumer: MessageConsumer,
  msg: ConsumeMessage,
  payload: unknown,
  handler: (data: { n: number }) => Promise<string>,
) =>
  consumer.consume({
    logger,
    queue: QUEUE,
    message: msg,
    schema,
    payload,
    handler,
  });

describe('MessageConsumer', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'log').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  it('procesa y confirma (ack) un mensaje válido', async () => {
    const { consumer } = setup();
    const handler = vi.fn().mockResolvedValue('applied');
    expect(
      await consume(consumer, message(), { n: 1 }, handler),
    ).toBeUndefined();
    expect(handler).toHaveBeenCalledWith(
      { n: 1 },
      expect.objectContaining({ messageId: 'm-1' }),
      { attempt: 1, isFinalAttempt: false },
    );
  });

  it('payload inválido → DLQ sin llamar al handler', async () => {
    const { consumer } = setup();
    const handler = vi.fn();
    const result = await consume(consumer, message(), { n: 'x' }, handler);
    expect(result).toEqual(new Nack(false));
    expect(handler).not.toHaveBeenCalled();
  });

  it('sin metadatos → DLQ', async () => {
    const { consumer } = setup();
    const result = await consume(
      consumer,
      message({ messageId: undefined }),
      { n: 1 },
      vi.fn(),
    );
    expect(result).toEqual(new Nack(false));
  });

  it('el handler falla → copia a la cola de espera de 1 s con el contador, y ack del original', async () => {
    const { consumer, publish } = setup();
    const result = await consume(consumer, message(), { n: 1 }, () =>
      Promise.reject(new Error('BD caída')),
    );
    expect(result).toBeUndefined();
    expect(publish).toHaveBeenCalledWith(
      '',
      'orders.saga.retry.1s',
      expect.any(Buffer),
      expect.objectContaining({
        messageId: 'm-1',
        headers: expect.objectContaining({ [RETRY_ATTEMPT_HEADER]: 1 }),
      }),
    );
  });

  it('agotados los reintentos → DLQ, y el handler supo que era el último intento', async () => {
    const { consumer, publish } = setup();
    const handler = vi.fn().mockRejectedValue(new Error('sigue caída'));
    const result = await consume(
      consumer,
      message({}, { [RETRY_ATTEMPT_HEADER]: 3 }),
      { n: 1 },
      handler,
    );
    expect(result).toEqual(new Nack(false));
    expect(publish).not.toHaveBeenCalled();
    expect(handler.mock.calls[0][2]).toEqual({
      attempt: 4,
      isFinalAttempt: true,
    });
  });

  it('si no se puede programar el reintento, se devuelve a la cola (requeue)', async () => {
    const { consumer } = setup(
      vi.fn().mockRejectedValue(new Error('canal cerrado')),
    );
    const result = await consume(consumer, message(), { n: 1 }, () =>
      Promise.reject(new Error('x')),
    );
    expect(result).toEqual(new Nack(true));
  });
});

describe('política de reintentos', () => {
  it('espera 1 s, 5 s y 30 s; luego DLQ', () => {
    const at = (retries: number) =>
      decideOnFailure(
        QUEUE,
        deliveryOf(message({}, { [RETRY_ATTEMPT_HEADER]: retries })),
      );
    expect(at(0)).toMatchObject({
      kind: 'retry',
      queue: 'orders.saga.retry.1s',
      nextRetry: 1,
    });
    expect(at(1)).toMatchObject({
      kind: 'retry',
      queue: 'orders.saga.retry.5s',
      nextRetry: 2,
    });
    expect(at(2)).toMatchObject({
      kind: 'retry',
      queue: 'orders.saga.retry.30s',
      nextRetry: 3,
    });
    expect(at(3)).toEqual({ kind: 'dead-letter' });
  });

  it('un contador corrupto cuenta como primera entrega', () => {
    expect(
      deliveryOf(message({}, { [RETRY_ATTEMPT_HEADER]: 'muchos' })),
    ).toEqual({
      attempt: 1,
      isFinalAttempt: false,
    });
  });

  it('nombres de las colas de espera', () => {
    expect(retryQueueName('inventory.commands', 500)).toBe(
      'inventory.commands.retry.500ms',
    );
  });
});

describe('traceFrom', () => {
  it('mantiene el correlationId y usa el mensaje actual como causa', () => {
    expect(
      traceFrom({
        messageId: 'm-9',
        correlationId: 'c-9',
        producer: 'orders',
        occurredAt: '2026-01-01T00:00:00.000Z',
        schemaVersion: 1,
      }),
    ).toEqual({ correlationId: 'c-9', causationId: 'm-9' });
  });
});
