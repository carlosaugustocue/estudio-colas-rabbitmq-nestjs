import { z } from 'zod';
import { baseEnvSchema } from '@bookstore/common';

export const simulatorEnvSchema = baseEnvSchema.extend({
  SIMULATOR_PORT: z.coerce.number().int().positive().default(4000),
  SIMULATOR_WEBHOOK_DELAY_MS: z.coerce.number().int().min(0).default(300),
  /** Clave secreta que payments presenta para cobrar. */
  PAYMENT_GATEWAY_API_KEY: z.string().min(16),
  /** Secreto compartido con payments para firmar los webhooks. */
  PAYMENT_WEBHOOK_SECRET: z.string().min(16),
  PAYMENTS_WEBHOOK_URL: z.url(),
});
