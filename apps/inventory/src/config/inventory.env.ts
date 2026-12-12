import { z } from 'zod';
import { baseEnvSchema, rabbitEnvSchema } from '@bookstore/common';

export const inventoryEnvSchema = baseEnvSchema
  .extend(rabbitEnvSchema.shape)
  .extend({
    RABBITMQ_INVENTORY_PASSWORD: z.string().min(16),
    POSTGRES_HOST: z.string().min(1),
    POSTGRES_PORT: z.coerce.number().int().positive(),
    INVENTORY_DB_PASSWORD: z.string().min(16),
    INVENTORY_MIGRATIONS_DIR: z.string().default('apps/inventory/drizzle'),
    INVENTORY_PORT: z.coerce.number().int().positive().default(3003),
  });

export type InventoryEnv = z.infer<typeof inventoryEnvSchema>;
