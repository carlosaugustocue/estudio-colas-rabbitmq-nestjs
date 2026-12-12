import { Logger } from '@nestjs/common';
import { Nack } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import { z } from 'zod';
import { consumeMessage, traceFrom } from './consumer.js';

const logger = new Logger('test');
const schema = z.object({ n: z.number() });

const message = (props: Record<string, unknown> = {}): ConsumeMessage =>
  ({
    fields: { routingKey: 'x.y', redelivered: false },
    properties: {
      messageId: 'm-1',
      correlationId: 'c-1',
      appId: 'catalog',
      headers: {},
      ...props,
    },
  }) as unknown as ConsumeMessage;

describe('consumeMessage', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'log').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  it('procesa y confirma (ack) un mensaje válido', async () => {
    const handler = vi.fn().mockResolvedValue('applied');
    const result = await consumeMessage(
      logger,
      message(),
      schema,
      { n: 1 },
      handler,
    );
    expect(result).toBeUndefined();
    expect(handler).toHaveBeenCalledWith(
      { n: 1 },
      expect.objectContaining({ messageId: 'm-1', correlationId: 'c-1' }),
    );
  });

  it('payload inválido → Nack sin requeue (DLQ) sin llamar al handler', async () => {
    const handler = vi.fn();
    const result = await consumeMessage(
      logger,
      message(),
      schema,
      { n: 'x' },
      handler,
    );
    expect(result).toEqual(new Nack(false));
    expect(handler).not.toHaveBeenCalled();
  });

  it('productor desconocido → DLQ', async () => {
    const result = await consumeMessage(
      logger,
      message({ appId: 'intruso' }),
      schema,
      { n: 1 },
      vi.fn(),
    );
    expect(result).toEqual(new Nack(false));
  });

  it('error del handler → Nack con requeue (se reintenta)', async () => {
    const result = await consumeMessage(
      logger,
      message(),
      schema,
      { n: 1 },
      () => Promise.reject(new Error('BD caída')),
    );
    expect(result).toEqual(new Nack(true));
  });
});

describe('traceFrom', () => {
  it('mantiene la cadena y pone este mensaje como causa', () => {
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
