import { z } from 'zod';
import { baseEnvSchema, rabbitEnvSchema } from '@bookstore/common';

export const promotionsEnvSchema = baseEnvSchema
  .extend(rabbitEnvSchema.shape)
  .extend({
    RABBITMQ_PROMOTIONS_PASSWORD: z.string().min(16),
    POSTGRES_HOST: z.string().min(1),
    POSTGRES_PORT: z.coerce.number().int().positive(),
    PROMOTIONS_DB_PASSWORD: z.string().min(16),
    PROMOTIONS_MIGRATIONS_DIR: z.string().default('apps/promotions/drizzle'),
    PROMOTIONS_PORT: z.coerce.number().int().positive().default(3006),
    /**
     * Un uso apartado sin noticias del pedido después de esto se libera (el
     * pedido nunca se creó). Debe superar el plazo de pago de orders (15 min).
     */
    PROMOTIONS_RESERVATION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .default(3600),
  });

export type PromotionsEnv = z.infer<typeof promotionsEnvSchema>;
