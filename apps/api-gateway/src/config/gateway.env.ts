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
     * es la del socket; con N, la que queda N saltos atrás en X-Forwarded-For
     * (Railway pone dos). Mal ajustado, los clientes compartirían el límite de
     * peticiones con la IP del proxy.
     */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    GATEWAY_PORT: z.coerce.number().int().positive().default(3000),
    /** Documentación de la API en /api/docs (Swagger UI) y /api/docs-json. */
    API_DOCS_ENABLED: z.stringbool().default(true),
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
