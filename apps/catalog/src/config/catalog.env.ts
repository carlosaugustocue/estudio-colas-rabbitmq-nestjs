import { z } from 'zod';
import { baseEnvSchema, rabbitEnvSchema } from '@bookstore/common';

export const catalogEnvSchema = baseEnvSchema
  .extend(rabbitEnvSchema.shape)
  .extend({
    RABBITMQ_CATALOG_PASSWORD: z.string().min(16),
    POSTGRES_HOST: z.string().min(1),
    POSTGRES_PORT: z.coerce.number().int().positive(),
    CATALOG_DB_PASSWORD: z.string().min(16),
    CATALOG_MIGRATIONS_DIR: z.string().default('apps/catalog/drizzle'),
    CATALOG_PORT: z.coerce.number().int().positive().default(3002),
  });

export type CatalogEnv = z.infer<typeof catalogEnvSchema>;
