import { Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { Redis } from 'ioredis';

/** Prefijo de las claves en Redis: `throttle:<clave del guard>:hits|block`. */
export const THROTTLE_PREFIX = 'throttle:';

/** Si Redis no responde en este tiempo, la petición no espera al límite. */
const REDIS_TIMEOUT_MS = 250;
/** Como mucho un aviso por minuto mientras Redis siga caído. */
const WARN_EVERY_MS = 60_000;

/**
 * Un golpe, atómico en Redis (nadie se cuela entre leer y escribir):
 *   - si la clave está bloqueada, responde "bloqueado" sin contar;
 *   - si no, suma 1 en la ventana (que nace con el primer golpe y dura `ttl`);
 *   - al pasar del límite, bloquea `block` ms y borra la cuenta: al terminar
 *     el bloqueo se empieza de cero, como hace el almacenamiento en memoria.
 * Devuelve { golpes, ms que le quedan a la ventana, bloqueado, ms de bloqueo }.
 */
const HIT_SCRIPT = `
local hitsKey, blockKey = KEYS[1], KEYS[2]
local ttl, limit, block = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])

local blockedFor = redis.call('PTTL', blockKey)
if blockedFor > 0 then
  return { limit + 1, blockedFor, 1, blockedFor }
end

local hits = redis.call('INCR', hitsKey)
if hits == 1 then
  redis.call('PEXPIRE', hitsKey, ttl)
end
local windowLeft = redis.call('PTTL', hitsKey)

if hits > limit and block > 0 then
  redis.call('SET', blockKey, '1', 'PX', block)
  redis.call('DEL', hitsKey)
  return { hits, block, 1, block }
end
return { hits, windowLeft, 0, 0 }
`;

/** Lo que el guard espera de cada golpe (el paquete no exporta el tipo). */
type ThrottlerStorageRecord = Awaited<
  ReturnType<ThrottlerStorage['increment']>
>;

const toSeconds = (ms: number): number => Math.max(0, Math.ceil(ms / 1000));

/**
 * Límite de peticiones compartido por todas las instancias del gateway: la
 * cuenta vive en Redis, no en la memoria de cada proceso. Con la memoria
 * local, dos instancias contaban por separado (el doble de intentos) y un
 * reinicio borraba los bloqueos.
 *
 * Si Redis falla, la petición pasa (con un aviso en el log): mejor un límite
 * flojo un rato que toda la API caída. Los intentos de login siguen frenados
 * por el bloqueo de cuenta de auth (5 fallos → 15 minutos).
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private lastWarnAt = 0;

  constructor(
    private readonly redis: Redis,
    private readonly timeoutMs = REDIS_TIMEOUT_MS,
  ) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const base = `${THROTTLE_PREFIX}${key}:${throttlerName}`;
    try {
      const [hits, windowLeftMs, blocked, blockLeftMs] = await this.hit(
        base,
        ttl,
        limit,
        blockDuration,
      );
      return {
        totalHits: hits,
        timeToExpire: toSeconds(windowLeftMs),
        isBlocked: blocked === 1,
        timeToBlockExpire: toSeconds(blockLeftMs),
      };
    } catch (error: unknown) {
      this.warnUnavailable(error);
      return {
        totalHits: 0,
        timeToExpire: toSeconds(ttl),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }
  }

  private async hit(
    base: string,
    ttl: number,
    limit: number,
    blockDuration: number,
  ): Promise<[number, number, number, number]> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Redis no respondió en ${this.timeoutMs} ms`)),
        this.timeoutMs,
      );
    });
    try {
      const result = await Promise.race([
        this.redis.eval(
          HIT_SCRIPT,
          2,
          `${base}:hits`,
          `${base}:block`,
          Math.round(ttl),
          limit,
          Math.round(blockDuration),
        ),
        timeout,
      ]);
      return (result as number[]).map(Number) as [
        number,
        number,
        number,
        number,
      ];
    } finally {
      clearTimeout(timer);
    }
  }

  private warnUnavailable(error: unknown): void {
    const now = Date.now();
    if (now - this.lastWarnAt < WARN_EVERY_MS) {
      return;
    }
    this.lastWarnAt = now;
    this.logger.warn({
      msg: 'Redis no disponible: el límite de peticiones se omite hasta que vuelva',
      err: error,
    });
  }
}
