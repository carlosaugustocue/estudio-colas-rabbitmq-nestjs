import { z } from 'zod';
import { baseEnvSchema, rabbitEnvSchema } from '@bookstore/common';

export const ordersEnvSchema = baseEnvSchema
  .extend(rabbitEnvSchema.shape)
  .extend({
    RABBITMQ_ORDERS_PASSWORD: z.string().min(16),
    POSTGRES_HOST: z.string().min(1),
    POSTGRES_PORT: z.coerce.number().int().positive(),
    ORDERS_DB_PASSWORD: z.string().min(16),
    ORDERS_MIGRATIONS_DIR: z.string().default('apps/orders/drizzle'),
    ORDERS_PORT: z.coerce.number().int().positive().default(3004),
  });
