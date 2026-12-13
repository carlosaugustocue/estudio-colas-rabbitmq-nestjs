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
    /** Plazo para pagar un pedido; al vencer se libera el stock (15 min por defecto). */
    ORDERS_PAYMENT_TIMEOUT_SECONDS: z.coerce.number().int().min(5).default(900),
    /** Envíos: dentro de la ciudad de la bodega (LOCAL) o al resto del país. En centavos. */
    SHIPPING_ORIGIN_CITY: z.string().min(2).default('Bogotá'),
    SHIPPING_LOCAL_CENTS: z.coerce.number().int().min(0).default(800_000),
    SHIPPING_NATIONAL_CENTS: z.coerce.number().int().min(0).default(1_500_000),
  });
export type OrdersEnv = z.infer<typeof ordersEnvSchema>;
