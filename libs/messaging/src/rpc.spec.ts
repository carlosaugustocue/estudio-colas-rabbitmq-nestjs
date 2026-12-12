import { Logger } from '@nestjs/common';
import type { ConsumeMessage } from 'amqplib';
import { z } from 'zod';
import { rpcOk } from '@bookstore/contracts';
import { quorumQueueWithDeadLetter } from './dead-letter.js';
import { correlationIdOf, handleRpc, rpcQueueName } from './rpc.js';

describe('rpcQueueName', () => {
  it('pone el nombre del servicio delante y "rpc" en medio', () => {
    expect(rpcQueueName('catalog.create-book')).toBe('catalog.rpc.create-book');
    expect(rpcQueueName('auth.get-user')).toBe('auth.rpc.get-user');
  });

  it('rechaza routing keys sin operación', () => {
    expect(() => rpcQueueName('catalog')).toThrow();
  });
});

describe('correlationIdOf', () => {
  const msg = (headers: Record<string, unknown>) =>
    ({ properties: { headers } }) as unknown as ConsumeMessage;

  it('lee el header x-correlation-id', () => {
    expect(correlationIdOf(msg({ 'x-correlation-id': 'abc-12345' }))).toBe(
      'abc-12345',
    );
  });

  it('ignora valores que no son texto', () => {
    expect(correlationIdOf(msg({ 'x-correlation-id': 42 }))).toBeUndefined();
  });
});

describe('handleRpc', () => {
  const logger = new Logger('test');
  const schema = z.object({ n: z.number() });

  beforeEach(() => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  it('pasa la petición validada a la acción', async () => {
    const result = await handleRpc(logger, 'op', schema, { n: 2 }, (req) =>
      Promise.resolve(rpcOk(req.n * 2)),
    );
    expect(result).toEqual({ ok: true, data: 4 });
  });

  it('responde VALIDATION_FAILED sin llamar a la acción', async () => {
    const action = vi.fn();
    const result = await handleRpc(logger, 'op', schema, { n: 'x' }, action);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED' },
    });
    expect(action).not.toHaveBeenCalled();
  });

  it('convierte un error inesperado en INTERNAL sin filtrar el mensaje', async () => {
    const result = await handleRpc(logger, 'op', schema, { n: 1 }, () =>
      Promise.reject(new Error('password=secreta')),
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'Error interno' },
    });
  });
});

describe('quorumQueueWithDeadLetter', () => {
  it('declara cola quorum con límite de entregas y DLQ propia', () => {
    expect(quorumQueueWithDeadLetter('inventory.x', 3)).toEqual({
      durable: true,
      deadLetterExchange: 'bookstore.dlx',
      deadLetterRoutingKey: 'inventory.x',
      arguments: { 'x-queue-type': 'quorum', 'x-delivery-limit': 3 },
    });
  });
});
