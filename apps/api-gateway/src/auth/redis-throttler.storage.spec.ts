import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

const fakeRedis = (evalImpl: () => Promise<unknown>) =>
  ({ eval: vi.fn(evalImpl) }) as unknown as Redis;

describe('RedisThrottlerStorage (sin Redis real)', () => {
  it('traduce la respuesta del script: milisegundos → segundos', async () => {
    const storage = new RedisThrottlerStorage(
      fakeRedis(async () => [6, 30_000, 1, 59_001]),
    );
    await expect(
      storage.increment('k', 60_000, 5, 60_000, 'default'),
    ).resolves.toEqual({
      totalHits: 6,
      timeToExpire: 30,
      isBlocked: true,
      timeToBlockExpire: 60,
    });
  });

  it('si Redis falla, la petición pasa en vez de tumbar la API', async () => {
    const storage = new RedisThrottlerStorage(
      fakeRedis(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );
    await expect(
      storage.increment('k', 60_000, 5, 60_000, 'default'),
    ).resolves.toMatchObject({ isBlocked: false, totalHits: 0 });
  });

  it('si Redis no responde, no deja la petición colgada', async () => {
    const storage = new RedisThrottlerStorage(
      fakeRedis(() => new Promise(() => undefined)),
      20,
    );
    const started = Date.now();
    await expect(
      storage.increment('k', 60_000, 5, 60_000, 'default'),
    ).resolves.toMatchObject({ isBlocked: false });
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
