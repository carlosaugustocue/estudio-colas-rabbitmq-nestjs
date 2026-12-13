import { describe, expect, it } from 'vitest';
import { paymentsEnvSchema } from './payments.env.js';

const base = {
  RABBITMQ_HOST: 'rabbitmq',
  RABBITMQ_PORT: '5672',
  RABBITMQ_VHOST: 'bookstore',
  RABBITMQ_PAYMENTS_PASSWORD: 'x'.repeat(16),
  POSTGRES_HOST: 'postgres',
  POSTGRES_PORT: '5432',
  PAYMENTS_DB_PASSWORD: 'x'.repeat(16),
  PAYMENT_PROVIDER: 'simulator',
  PAYMENT_GATEWAY_URL: 'http://simulator:4000',
  PAYMENT_GATEWAY_API_KEY: 'k'.repeat(16),
  PAYMENT_WEBHOOK_SECRET: 's'.repeat(16),
};

describe('simulador y NODE_ENV=production', () => {
  it('se permite en desarrollo', () => {
    expect(paymentsEnvSchema.safeParse(base).success).toBe(true);
  });

  it('se rechaza en producción por defecto', () => {
    const result = paymentsEnvSchema.safeParse({
      ...base,
      NODE_ENV: 'production',
    });
    expect(result.success).toBe(false);
  });

  it('se permite en producción solo con el opt-in de demostración', () => {
    const result = paymentsEnvSchema.safeParse({
      ...base,
      NODE_ENV: 'production',
      PAYMENTS_ALLOW_SIMULATOR_IN_PRODUCTION: 'true',
    });
    expect(result.success).toBe(true);
  });
});
