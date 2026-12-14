import { z } from 'zod';
import { baseEnvSchema, rabbitEnvSchema } from '@bookstore/common';

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

export const notificationsEnvSchema = baseEnvSchema
  .extend(rabbitEnvSchema.shape)
  .extend({
    RABBITMQ_NOTIFICATIONS_PASSWORD: z.string().min(16),
    POSTGRES_HOST: z.string().min(1),
    POSTGRES_PORT: z.coerce.number().int().positive(),
    NOTIFICATIONS_DB_PASSWORD: z.string().min(16),
    NOTIFICATIONS_MIGRATIONS_DIR: z
      .string()
      .default('apps/notifications/drizzle'),
    NOTIFICATIONS_PORT: z.coerce.number().int().positive().default(3007),
    SMTP_HOST: z.string().min(1),
    SMTP_PORT: z.coerce.number().int().positive(),
    /**
     * required: el servidor debe ofrecer STARTTLS (producción).
     * opportunistic: lo usa si lo ofrece (Mailpit en desarrollo no lo ofrece).
     */
    SMTP_STARTTLS: z
      .enum(['required', 'opportunistic', 'never'])
      .default('opportunistic'),
    SMTP_USER: optional(z.string().min(1)),
    SMTP_PASSWORD: optional(z.string().min(1)),
    MAIL_FROM: z.string().min(3).default('Librería <no-reply@libreria.local>'),
    /** Dirección pública de la tienda: los enlaces de los correos de cuenta apuntan aquí. */
    APP_PUBLIC_URL: z.url().default('http://localhost:3000'),
    /** Buzón de operación para alertas (stock bajo, devoluciones fallidas). Sin él, solo push. */
    NOTIFICATIONS_OPS_EMAIL: optional(z.email()),
  })
  .refine((env) => !env.SMTP_USER === !env.SMTP_PASSWORD, {
    message: 'SMTP_USER y SMTP_PASSWORD van juntos',
    path: ['SMTP_PASSWORD'],
  });

export type NotificationsEnv = z.infer<typeof notificationsEnvSchema>;
