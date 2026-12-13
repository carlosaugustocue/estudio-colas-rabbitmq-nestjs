import { z } from 'zod';
import { pemEnvShape } from './pem.js';

export const baseEnvSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace'])
    .default('info'),
  /**
   * Interfaz donde escucha el HTTP de los servicios internos. En local,
   * 127.0.0.1 (nadie de fuera los alcanza); en contenedores, '::' para que
   * los demás servicios de la red privada lleguen a ellos.
   */
  HTTP_HOST: z.string().min(1).default('127.0.0.1'),
});

export const rabbitEnvSchema = z.object({
  RABBITMQ_HOST: z.string().min(1),
  RABBITMQ_PORT: z.coerce.number().int().positive(),
  RABBITMQ_VHOST: z.string().min(1),
  RABBITMQ_PREFETCH: z.coerce.number().int().positive().default(10),
  /**
   * Llave pública de los access tokens (contenido o archivo). Todo servicio
   * del bus la necesita para verificar la identidad que llega en cada RPC; si
   * falta, el servicio no arranca (lo comprueba MessagingModule).
   */
  ...pemEnvShape('JWT_PUBLIC_KEY'),
});

export const redisEnvSchema = z.object({
  REDIS_HOST: z.string().min(1),
  REDIS_PORT: z.coerce.number().int().positive(),
  REDIS_PASSWORD: z.string().min(16),
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;

export class InvalidEnvironmentError extends Error {
  constructor(issues: readonly string[]) {
    super(
      `Variables de entorno inválidas:\n${issues.map((i) => `  - ${i}`).join('\n')}`,
    );
    this.name = 'InvalidEnvironmentError';
  }
}

/**
 * Devuelve una función `validate` para `ConfigModule.forRoot`. Si algo falla,
 * el servicio no arranca. El error lista qué variable falló y por qué, pero
 * nunca su valor, porque podría ser un secreto.
 */
export function createEnvValidator<T extends z.ZodType>(
  schema: T,
): (raw: Record<string, unknown>) => z.infer<T> {
  return (raw) => {
    const result = schema.safeParse(raw);
    if (result.success) {
      return result.data;
    }
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.code}`,
    );
    throw new InvalidEnvironmentError(issues);
  };
}
