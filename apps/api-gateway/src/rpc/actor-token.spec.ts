import { describe, expect, it, vi } from 'vitest';
import type { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import {
  ActorTokenContext,
  ActorTokenMiddleware,
} from './actor-token.context.js';
import { RpcClient } from './rpc-client.js';

function fakeAmqp() {
  const request = vi.fn(async () => ({ ok: true, data: 'ok' }));
  return { amqp: { request } as unknown as AmqpConnection, request };
}

const headersOf = (request: ReturnType<typeof vi.fn>) =>
  (request.mock.calls[0] as [{ headers: Record<string, string> }])[0].headers;

describe('identidad firmada en el gateway', () => {
  it('la RPC lleva el token de la petición en x-actor-token', async () => {
    const context = new ActorTokenContext();
    const { amqp, request } = fakeAmqp();
    const rpc = new RpcClient(amqp, context);

    await context.run('token-firmado', () =>
      rpc.call('catalog.create-book', {}, 'corr-1'),
    );

    expect(headersOf(request)).toEqual({
      'x-correlation-id': 'corr-1',
      'x-actor-token': 'token-firmado',
    });
  });

  it('sin petición autenticada no se inventa ningún token', async () => {
    const { amqp, request } = fakeAmqp();
    await new RpcClient(amqp, new ActorTokenContext()).call(
      'catalog.search-books',
      {},
    );
    expect(headersOf(request)).toEqual({});
  });

  it('el middleware solo toma tokens Bearer bien formados', () => {
    const context = new ActorTokenContext();
    const middleware = new ActorTokenMiddleware(context);
    const seen: (string | undefined)[] = [];
    const next = () => seen.push(context.current);

    for (const authorization of [
      'Bearer abc.def.ghi',
      'Basic eHg6eXk=',
      undefined,
    ]) {
      middleware.use(
        { headers: { authorization } } as never,
        {} as never,
        next,
      );
    }
    expect(seen).toEqual(['abc.def.ghi', undefined, undefined]);
  });
});
