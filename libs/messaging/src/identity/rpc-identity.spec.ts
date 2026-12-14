import { describe, expect, it, vi } from 'vitest';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { RABBIT_HANDLER } from '@golevelup/nestjs-rabbitmq';
import { firstValueFrom, of } from 'rxjs';
import type { AccessTokenVerifier } from '@bookstore/common';
import type { AccessTokenClaims } from '@bookstore/contracts';
import { claimedIdentity, decideIdentity } from './claimed-identity.js';
import { RpcIdentityInterceptor } from './rpc-identity.interceptor.js';

const USER = '0190a6e2-0000-7000-8000-0000000000aa';
const OTHER = '0190a6e2-0000-7000-8000-0000000000bb';
const customer: AccessTokenClaims = {
  sub: USER,
  email: 'cliente@libros.co',
  role: 'CUSTOMER',
  emailVerified: false,
};
const admin: AccessTokenClaims = { ...customer, role: 'ADMIN' };

describe('email verificado declarado', () => {
  const claimed = claimedIdentity({
    actor: { id: USER, role: 'CUSTOMER', emailVerified: true },
  });

  it('se lee del actor', () => {
    expect(claimed).toEqual({ id: USER, role: 'CUSTOMER', emailVerified: true });
  });

  it('un token sin verificar no respalda "emailVerified: true"', () => {
    expect(
      decideIdentity(claimed!, { present: true, claims: customer }),
    ).toEqual({ allowed: false, reason: 'mismatch' });
    expect(
      decideIdentity(claimed!, {
        present: true,
        claims: { ...customer, emailVerified: true },
      }),
    ).toEqual({ allowed: true });
  });
});

describe('claimedIdentity', () => {
  it('lee actor { id, role } y actorId', () => {
    expect(claimedIdentity({ actor: { id: USER, role: 'ADMIN' } })).toEqual({
      id: USER,
      role: 'ADMIN',
    });
    expect(claimedIdentity({ actorId: USER, userId: OTHER })).toEqual({
      id: USER,
    });
  });

  it('una petición sin actor es pública', () => {
    expect(claimedIdentity({ query: 'tolkien' })).toBeNull();
    expect(claimedIdentity(null)).toBeNull();
  });

  it('un actor mal formado nunca pasa como público', () => {
    expect(claimedIdentity({ actor: { id: USER, role: 'ROOT' } })).toEqual({
      id: '',
    });
    expect(claimedIdentity({ actor: null })).toEqual({ id: '' });
    expect(claimedIdentity({ actorId: 42 })).toEqual({ id: '' });
  });
});

describe('decideIdentity', () => {
  const claimed = { id: USER, role: 'CUSTOMER' as const };

  it('acepta el token del mismo usuario y rol', () => {
    expect(
      decideIdentity(claimed, { present: true, claims: customer }),
    ).toEqual({ allowed: true });
  });

  it('sin token, o con uno que no verifica, rechaza', () => {
    expect(decideIdentity(claimed, { present: false, claims: null })).toEqual({
      allowed: false,
      reason: 'missing-token',
    });
    expect(decideIdentity(claimed, { present: true, claims: null })).toEqual({
      allowed: false,
      reason: 'invalid-token',
    });
  });

  it('un cliente con su token no puede declararse ADMIN', () => {
    expect(
      decideIdentity(
        { id: USER, role: 'ADMIN' },
        { present: true, claims: customer },
      ),
    ).toEqual({ allowed: false, reason: 'mismatch' });
  });

  it('el token de otro usuario no sirve', () => {
    expect(
      decideIdentity(
        { id: OTHER, role: 'ADMIN' },
        { present: true, claims: admin },
      ),
    ).toEqual({ allowed: false, reason: 'mismatch' });
  });

  it('con actorId basta que coincida el usuario', () => {
    expect(
      decideIdentity({ id: USER }, { present: true, claims: admin }),
    ).toEqual({ allowed: true });
  });
});

describe('RpcIdentityInterceptor', () => {
  /** Contexto RPC de golevelup: el handler lleva su metadato y los args son (payload, msg). */
  function rpcContext(
    payload: unknown,
    options: { token?: string; replyTo?: string } = {},
  ): ExecutionContext {
    const handler = () => undefined;
    Reflect.defineMetadata(RABBIT_HANDLER, {}, handler);
    const msg = {
      fields: { routingKey: 'catalog.create-book' },
      properties: {
        replyTo: options.replyTo ?? 'amq.rabbitmq.reply-to',
        appId: 'gateway',
        headers: options.token ? { 'x-actor-token': options.token } : {},
      },
    };
    return {
      getHandler: () => handler,
      getArgs: () => [payload, msg],
    } as unknown as ExecutionContext;
  }

  const verifierFor = (claims: AccessTokenClaims | null) =>
    ({
      verify: vi.fn(async () => claims),
    }) as unknown as AccessTokenVerifier;

  const reached: CallHandler = { handle: () => of('handler') };

  async function run(
    interceptor: RpcIdentityInterceptor,
    context: ExecutionContext,
  ) {
    return firstValueFrom(await interceptor.intercept(context, reached));
  }

  it('deja pasar al ADMIN con su token firmado', async () => {
    const interceptor = new RpcIdentityInterceptor(verifierFor(admin));
    await expect(
      run(
        interceptor,
        rpcContext({ actor: { id: USER, role: 'ADMIN' } }, { token: 't' }),
      ),
    ).resolves.toBe('handler');
  });

  it('un "ADMIN" sin token recibe FORBIDDEN y no llega al handler', async () => {
    const interceptor = new RpcIdentityInterceptor(verifierFor(admin));
    await expect(
      run(interceptor, rpcContext({ actor: { id: USER, role: 'ADMIN' } })),
    ).resolves.toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('un cliente que se declara ADMIN recibe FORBIDDEN', async () => {
    const interceptor = new RpcIdentityInterceptor(verifierFor(customer));
    await expect(
      run(
        interceptor,
        rpcContext({ actor: { id: USER, role: 'ADMIN' } }, { token: 't' }),
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('las consultas públicas y los eventos no necesitan token', async () => {
    const interceptor = new RpcIdentityInterceptor(verifierFor(null));
    await expect(
      run(interceptor, rpcContext({ bookIds: [USER] })),
    ).resolves.toBe('handler');
    await expect(
      run(
        interceptor,
        rpcContext({ actor: { id: USER, role: 'ADMIN' } }, { replyTo: '' }),
      ),
    ).resolves.toBe('handler');
  });
});
