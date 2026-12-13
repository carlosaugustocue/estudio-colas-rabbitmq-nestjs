import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { checkPemEnv, loadPem, pemEnvShape } from './pem.js';

const schema = z
  .object(pemEnvShape('KEY'))
  .superRefine((env, ctx) => checkPemEnv(env, 'KEY', ctx));

describe('llaves PEM por variable o por archivo', () => {
  it('acepta solo el contenido o solo la ruta', () => {
    expect(schema.safeParse({ KEY: 'pem' }).success).toBe(true);
    expect(schema.safeParse({ KEY_PATH: '/k.pem' }).success).toBe(true);
  });

  it('rechaza ninguna de las dos o ambas', () => {
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ KEY: '', KEY_PATH: '' }).success).toBe(false);
    expect(schema.safeParse({ KEY: 'pem', KEY_PATH: '/k.pem' }).success).toBe(
      false,
    );
  });

  it('lee el contenido y convierte los \\n escapados', () => {
    const env: Record<string, string> = { KEY: 'linea1\\nlinea2' };
    expect(loadPem((k) => env[k], 'KEY')).toBe('linea1\nlinea2');
  });

  it('lee el archivo cuando se da la ruta', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pem-'));
    const file = join(dir, 'k.pem');
    writeFileSync(file, 'desde-archivo');
    const env: Record<string, string> = { KEY_PATH: file };
    expect(loadPem((k) => env[k], 'KEY')).toBe('desde-archivo');
  });
});
