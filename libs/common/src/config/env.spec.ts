import { z } from 'zod';
import { baseEnvSchema, createEnvValidator } from './env.js';

describe('createEnvValidator', () => {
  const schema = baseEnvSchema.extend({
    PORT: z.coerce.number().int().positive(),
    SECRET: z.string().min(8),
  });
  const validate = createEnvValidator(schema);

  it('convierte tipos y aplica valores por defecto', () => {
    expect(validate({ PORT: '3000', SECRET: 'super-secret' })).toEqual({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      HTTP_HOST: '127.0.0.1',
      PORT: 3000,
      SECRET: 'super-secret',
    });
  });

  it('falla al arrancar listando cada variable inválida', () => {
    expect(() => validate({ PORT: 'abc' })).toThrow(/PORT[\s\S]*SECRET/);
  });

  it('nunca incluye el valor recibido en el mensaje de error (podría ser un secreto)', () => {
    let message = '';
    try {
      validate({ PORT: '3000', SECRET: 'corta' });
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : '';
    }

    expect(message).toContain('SECRET');
    expect(message).not.toContain('corta');
  });
});
