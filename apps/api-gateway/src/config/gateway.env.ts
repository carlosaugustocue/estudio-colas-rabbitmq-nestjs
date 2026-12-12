import { z } from 'zod';
import {
  baseEnvSchema,
  rabbitEnvSchema,
  redisEnvSchema,
} from '@bookstore/common';

export const gatewayEnvSchema = baseEnvSchema
  .extend(rabbitEnvSchema.shape)
  .extend(redisEnvSchema.shape)
  .extend({
    RABBITMQ_GATEWAY_PASSWORD: z.string().min(16),
    JWT_PUBLIC_KEY_PATH: z.string().min(1),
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
  });

export type GatewayEnv = z.infer<typeof gatewayEnvSchema>;
