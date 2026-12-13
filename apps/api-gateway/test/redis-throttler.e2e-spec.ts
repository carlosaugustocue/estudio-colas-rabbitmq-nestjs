import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import {
  RedisThrottlerStorage,
  THROTTLE_PREFIX,
} from '../src/auth/redis-throttler.storage.js';

// Contra el Redis de desarrollo (pnpm infra:up). Lee la conexión de .env.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}
const configured = Boolean(process.env.REDIS_PASSWORD);

describe.skipIf(!configured)('RedisThrottlerStorage contra Redis real', () => {
  let redis: Redis;
  const keys: string[] = [];
  const newKey = () => {
    const key = `e2e-${randomUUID()}`;
    keys.push(key);
    return key;
  };

  beforeAll(() => {
    redis = new Redis({
      host: process.env.REDIS_HOST ?? 'localhost',
      port: Number(process.env.REDIS_PORT),
      password: process.env.REDIS_PASSWORD,
    });
  });

  afterAll(async () => {
    for (const key of keys) {
      await redis.del(
        `${THROTTLE_PREFIX}${key}:default:hits`,
        `${THROTTLE_PREFIX}${key}:default:block`,
      );
    }
    await redis.quit();
  });

  it('cuenta hasta el límite y al pasarlo bloquea', async () => {
    const storage = new RedisThrottlerStorage(redis);
    const key = newKey();
    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(await storage.increment(key, 60_000, 3, 60_000, 'default'));
    }
    expect(results.map((r) => [r.totalHits, r.isBlocked])).toEqual([
      [1, false],
      [2, false],
      [3, false],
      [4, true],
    ]);
    expect(results[3].timeToBlockExpire).toBe(60);
    // Bloqueado: los siguientes golpes no cuentan, siguen bloqueados.
    await expect(
      storage.increment(key, 60_000, 3, 60_000, 'default'),
    ).resolves.toMatchObject({ isBlocked: true });
  });

  it('dos instancias del gateway comparten la misma cuenta', async () => {
    const gatewayA = new RedisThrottlerStorage(redis);
    const gatewayB = new RedisThrottlerStorage(redis);
    const key = newKey();
    await gatewayA.increment(key, 60_000, 2, 60_000, 'default');
    await gatewayB.increment(key, 60_000, 2, 60_000, 'default');
    await expect(
      gatewayA.increment(key, 60_000, 2, 60_000, 'default'),
    ).resolves.toMatchObject({ totalHits: 3, isBlocked: true });
  });

  it('al terminar el bloqueo se empieza de cero', async () => {
    const storage = new RedisThrottlerStorage(redis);
    const key = newKey();
    await storage.increment(key, 60_000, 1, 300, 'default');
    await expect(
      storage.increment(key, 60_000, 1, 300, 'default'),
    ).resolves.toMatchObject({ isBlocked: true });
    await new Promise((r) => setTimeout(r, 400));
    await expect(
      storage.increment(key, 60_000, 1, 300, 'default'),
    ).resolves.toMatchObject({ totalHits: 1, isBlocked: false });
  });

  it('la ventana caduca sola: Redis no acumula claves', async () => {
    const storage = new RedisThrottlerStorage(redis);
    const key = newKey();
    await storage.increment(key, 200, 5, 200, 'default');
    const ttl = await redis.pttl(`${THROTTLE_PREFIX}${key}:default:hits`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(200);
  });
});
