import { z } from 'zod';
import {
  baseEnvSchema,
  checkPemEnv,
  pemEnvShape,
  rabbitEnvSchema,
  redisEnvSchema,
} from '@bookstore/common';

export const gatewayEnvSchema = baseEnvSchema
  .extend(rabbitEnvSchema.shape)
  .extend(redisEnvSchema.shape)
  .extend({
    RABBITMQ_GATEWAY_PASSWORD: z.string().min(16),
    // La llave pública: contenido (JWT_PUBLIC_KEY) o archivo (JWT_PUBLIC_KEY_PATH).
    ...pemEnvShape('JWT_PUBLIC_KEY'),
    /**
     * Proxies delante del gateway (Railway pone uno). Con 0, la IP del cliente
     * es la del socket; con 1, la que el proxy anota en X-Forwarded-For. Sin
     * esto, detrás de un proxy todos los clientes compartirían el límite de
     * peticiones de una sola IP.
     */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    GATEWAY_PORT: z.coerce.number().int().positive().default(3000),
    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean),
      ),
  })
  .superRefine((env, ctx) => checkPemEnv(env, 'JWT_PUBLIC_KEY', ctx));

export type GatewayEnv = z.infer<typeof gatewayEnvSchema>;
