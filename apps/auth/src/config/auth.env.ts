import { z } from 'zod';
import {
  baseEnvSchema,
  checkPemEnv,
  pemEnvShape,
  rabbitEnvSchema,
} from '@bookstore/common';
import { passwordSchema } from '@bookstore/contracts';

export const authEnvSchema = baseEnvSchema
  .extend(rabbitEnvSchema.shape)
  .extend({
    RABBITMQ_AUTH_PASSWORD: z.string().min(16),
    POSTGRES_HOST: z.string().min(1),
    POSTGRES_PORT: z.coerce.number().int().positive(),
    AUTH_DB_PASSWORD: z.string().min(16),
    AUTH_MIGRATIONS_DIR: z.string().default('apps/auth/drizzle'),
    AUTH_PORT: z.coerce.number().int().positive().default(3001),
    // La llave privada: contenido (JWT_PRIVATE_KEY) o archivo (JWT_PRIVATE_KEY_PATH).
    ...pemEnvShape('JWT_PRIVATE_KEY'),
    JWT_KEY_ID: z.string().min(1),
    JWT_ACCESS_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(3600)
      .default(900),
    AUTH_BOOTSTRAP_ADMIN_EMAIL: z.email(),
    AUTH_BOOTSTRAP_ADMIN_PASSWORD: passwordSchema,
  })
  .superRefine((env, ctx) => checkPemEnv(env, 'JWT_PRIVATE_KEY', ctx));

export type AuthEnv = z.infer<typeof authEnvSchema>;
