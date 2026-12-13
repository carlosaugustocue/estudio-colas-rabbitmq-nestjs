import { readFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * Una llave PEM llega de una de dos formas:
 *   - `<NAME>`: el contenido, para plataformas sin archivos (Railway).
 *   - `<NAME>_PATH`: la ruta a un archivo, como en desarrollo.
 * Exactamente una de las dos debe estar definida.
 */
export function pemEnvShape<N extends string>(name: N) {
  const optional = z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().min(1).optional(),
  );
  return { [name]: optional, [`${name}_PATH`]: optional } as Record<
    N | `${N}_PATH`,
    typeof optional
  >;
}

/** Para `superRefine`: exige exactamente una de las dos formas. */
export function checkPemEnv(
  env: Record<string, unknown>,
  name: string,
  ctx: z.RefinementCtx,
): void {
  const inline = Boolean(env[name]);
  const path = Boolean(env[`${name}_PATH`]);
  if (inline === path) {
    ctx.addIssue({
      code: 'custom',
      path: [name],
      message: `define ${name} o ${name}_PATH (solo una)`,
    });
  }
}

/** Lee la llave ya validada. Acepta `\n` escapados, como los guardan algunos paneles. */
export function loadPem(
  read: (key: string) => string | undefined,
  name: string,
): string {
  const inline = read(name);
  if (inline) {
    return inline.includes('\\n') ? inline.replaceAll('\\n', '\n') : inline;
  }
  const path = read(`${name}_PATH`);
  if (!path) {
    throw new Error(`Falta ${name} o ${name}_PATH`);
  }
  return readFileSync(path, 'utf8');
}
