import { z } from 'zod';
import { baseEnvSchema, rabbitEnvSchema } from '@bookstore/common';
import { PAYMENT_PROVIDERS } from '@bookstore/contracts';

/** Una variable vacía en .env cuenta como "no configurada". */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());
const secret = optional(z.string().min(16));
const key = (prefix: RegExp) => optional(z.string().regex(prefix));

/** Variables que necesita cada pasarela. Solo se exigen las de las pasarelas activas. */
export const PROVIDER_ENV = {
  simulator: [
    'PAYMENT_GATEWAY_URL',
    'PAYMENT_GATEWAY_API_KEY',
    'PAYMENT_WEBHOOK_SECRET',
  ],
  wompi: [
    'WOMPI_PUBLIC_KEY',
    'WOMPI_PRIVATE_KEY',
    'WOMPI_EVENTS_SECRET',
    'WOMPI_INTEGRITY_SECRET',
  ],
  stripe: [
    'STRIPE_SECRET_KEY',
    'STRIPE_PUBLISHABLE_KEY',
    'STRIPE_WEBHOOK_SECRET',
  ],
} as const;

const providerList = z
  .string()
  .default('')
  .transform((raw) =>
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.enum(PAYMENT_PROVIDERS)));

export const paymentsEnvSchema = baseEnvSchema
  .extend(rabbitEnvSchema.shape)
  .extend({
    RABBITMQ_PAYMENTS_PASSWORD: z.string().min(16),
    POSTGRES_HOST: z.string().min(1),
    POSTGRES_PORT: z.coerce.number().int().positive(),
    PAYMENTS_DB_PASSWORD: z.string().min(16),
    PAYMENTS_MIGRATIONS_DIR: z.string().default('apps/payments/drizzle'),
    PAYMENTS_PORT: z.coerce.number().int().positive().default(3005),

    /** Pasarela para los cobros nuevos (patrón Strategy). */
    PAYMENT_PROVIDER: z.enum(PAYMENT_PROVIDERS).default('simulator'),
    /**
     * Otras pasarelas que siguen configuradas (separadas por comas): al
     * cambiar de pasarela, los pagos viejos se terminan de atender (webhooks,
     * devoluciones, conciliación) con la suya.
     */
    PAYMENT_PROVIDERS_ENABLED: providerList,
    /** Un pago que espera a la pasarela más que esto se concilia preguntándole. */
    PAYMENTS_RECONCILE_AFTER_SECONDS: z.coerce
      .number()
      .int()
      .min(10)
      .default(120),

    /**
     * Despliegue de demostración: permite el simulador con NODE_ENV=production.
     * Solo para mostrar el sistema sin pasarela real; nunca con clientes reales.
     */
    PAYMENTS_ALLOW_SIMULATOR_IN_PRODUCTION: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),

    PAYMENT_GATEWAY_URL: optional(z.url()),
    PAYMENT_GATEWAY_API_KEY: secret,
    PAYMENT_WEBHOOK_SECRET: secret,

    WOMPI_BASE_URL: z.url().default('https://sandbox.wompi.co/v1'),
    WOMPI_PUBLIC_KEY: key(/^pub_(test|prod)_[A-Za-z0-9]{8,}$/),
    WOMPI_PRIVATE_KEY: key(/^prv_(test|prod)_[A-Za-z0-9]{8,}$/),
    WOMPI_EVENTS_SECRET: key(/^(test|prod)_events_[A-Za-z0-9]{8,}$/),
    WOMPI_INTEGRITY_SECRET: key(/^(test|prod)_integrity_[A-Za-z0-9]{8,}$/),

    STRIPE_API_URL: z.url().default('https://api.stripe.com'),
    STRIPE_SECRET_KEY: key(/^(sk|rk)_(test|live)_[A-Za-z0-9]{8,}$/),
    STRIPE_PUBLISHABLE_KEY: key(/^pk_(test|live)_[A-Za-z0-9]{8,}$/),
    STRIPE_WEBHOOK_SECRET: key(/^whsec_[A-Za-z0-9]{8,}$/),
  })
  .superRefine((env, ctx) => {
    for (const provider of activeProviders(env)) {
      for (const name of PROVIDER_ENV[provider]) {
        if (!env[name]) {
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: `requerida por la pasarela ${provider}`,
          });
        }
      }
    }
    if (env.NODE_ENV === 'production') {
      if (
        activeProviders(env).includes('simulator') &&
        !env.PAYMENTS_ALLOW_SIMULATOR_IN_PRODUCTION
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['PAYMENT_PROVIDER'],
          message: 'el simulador no se permite en producción',
        });
      }
      const sandbox = [
        env.WOMPI_BASE_URL.includes('sandbox') && env.WOMPI_PUBLIC_KEY,
        env.STRIPE_SECRET_KEY?.includes('_test_'),
      ];
      if (sandbox.some(Boolean)) {
        ctx.addIssue({
          code: 'custom',
          path: ['PAYMENT_PROVIDER'],
          message: 'llaves o URL de pruebas en producción',
        });
      }
    }
  });

export type PaymentsEnv = z.infer<typeof paymentsEnvSchema>;

/** La pasarela activa más las que siguen habilitadas, sin repetir. */
export function activeProviders(env: {
  PAYMENT_PROVIDER: (typeof PAYMENT_PROVIDERS)[number];
  PAYMENT_PROVIDERS_ENABLED: (typeof PAYMENT_PROVIDERS)[number][];
}): (typeof PAYMENT_PROVIDERS)[number][] {
  return [...new Set([env.PAYMENT_PROVIDER, ...env.PAYMENT_PROVIDERS_ENABLED])];
}
