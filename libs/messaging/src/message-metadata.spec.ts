import type { ConsumeMessage } from 'amqplib';
import { MESSAGE_HEADERS } from '@bookstore/contracts';
import {
  createMessageMetadata,
  readMessageMetadata,
  toPublishOptions,
} from './message-metadata.js';

const fixedDeps = {
  newId: () => 'msg-1',
  now: () => new Date('2026-12-12T10:00:00.000Z'),
};

describe('createMessageMetadata', () => {
  it('genera messageId y fecha, y usa el messageId como correlationId si no se recibe uno', () => {
    const meta = createMessageMetadata(
      { producer: 'gateway', schemaVersion: 1 },
      fixedDeps,
    );

    expect(meta).toEqual({
      messageId: 'msg-1',
      correlationId: 'msg-1',
      producer: 'gateway',
      occurredAt: '2026-12-12T10:00:00.000Z',
      schemaVersion: 1,
    });
  });

  it('conserva correlationId y causationId recibidos para seguir la cadena', () => {
    const meta = createMessageMetadata(
      {
        producer: 'orders',
        schemaVersion: 2,
        correlationId: 'corr-9',
        causationId: 'msg-0',
      },
      fixedDeps,
    );

    expect(meta.correlationId).toBe('corr-9');
    expect(meta.causationId).toBe('msg-0');
  });
});

describe('toPublishOptions', () => {
  it('marca el mensaje como persistente y JSON, con los metadatos en propiedades y headers', () => {
    const meta = createMessageMetadata(
      { producer: 'gateway', schemaVersion: 1, causationId: 'msg-0' },
      fixedDeps,
    );

    expect(toPublishOptions(meta)).toEqual({
      persistent: true,
      contentType: 'application/json',
      messageId: 'msg-1',
      correlationId: 'msg-1',
      appId: 'gateway',
      timestamp: Math.floor(
        new Date('2026-12-12T10:00:00.000Z').getTime() / 1000,
      ),
      headers: {
        [MESSAGE_HEADERS.SCHEMA_VERSION]: 1,
        [MESSAGE_HEADERS.OCCURRED_AT]: '2026-12-12T10:00:00.000Z',
        [MESSAGE_HEADERS.CAUSATION_ID]: 'msg-0',
      },
    });
  });

  it('no incluye el header de causationId cuando no lo hay', () => {
    const meta = createMessageMetadata(
      { producer: 'gateway', schemaVersion: 1 },
      fixedDeps,
    );

    expect(toPublishOptions(meta).headers).not.toHaveProperty(
      MESSAGE_HEADERS.CAUSATION_ID,
    );
  });
});

describe('readMessageMetadata', () => {
  const asConsumeMessage = (
    properties: Record<string, unknown>,
  ): ConsumeMessage =>
    ({
      properties,
      fields: {},
      content: Buffer.from('{}'),
    }) as unknown as ConsumeMessage;

  it('reconstruye los metadatos publicados (ida y vuelta)', () => {
    const meta = createMessageMetadata(
      {
        producer: 'payments',
        schemaVersion: 3,
        correlationId: 'corr-1',
        causationId: 'msg-0',
      },
      fixedDeps,
    );

    expect(
      readMessageMetadata(asConsumeMessage({ ...toPublishOptions(meta) })),
    ).toEqual(meta);
  });

  it('rechaza mensajes sin messageId: sin él no se puede garantizar idempotencia', () => {
    const msg = asConsumeMessage({ appId: 'gateway', headers: {} });

    expect(() => readMessageMetadata(msg)).toThrow(/messageId/);
  });

  it('rechaza productores desconocidos', () => {
    const msg = asConsumeMessage({
      messageId: 'm',
      correlationId: 'c',
      appId: 'hacker',
      headers: {},
    });

    expect(() => readMessageMetadata(msg)).toThrow(/producer/);
  });
});
