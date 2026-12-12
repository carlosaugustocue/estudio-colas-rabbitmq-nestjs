import { z } from 'zod';
import { baseEnvSchema, rabbitEnvSchema } from '@bookstore/common';

export const paymentsEnvSchema = baseEnvSchema
  .extend(rabbitEnvSchema.shape)
  .extend({
    RABBITMQ_PAYMENTS_PASSWORD: z.string().min(16),
    POSTGRES_HOST: z.string().min(1),
    POSTGRES_PORT: z.coerce.number().int().positive(),
    PAYMENTS_DB_PASSWORD: z.string().min(16),
    PAYMENTS_MIGRATIONS_DIR: z.string().default('apps/payments/drizzle'),
    PAYMENTS_PORT: z.coerce.number().int().positive().default(3005),
    PAYMENT_GATEWAY_URL: z.url(),
    PAYMENT_GATEWAY_API_KEY: z.string().min(16),
    PAYMENT_WEBHOOK_SECRET: z.string().min(16),
  });
