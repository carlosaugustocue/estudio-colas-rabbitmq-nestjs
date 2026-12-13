import { createHash, timingSafeEqual } from 'node:crypto';

const sha256Hex = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

/**
 * Firma de integridad de una transacción: SHA-256 de
 * referencia + monto en centavos + moneda + secreto de integridad.
 * Impide que alguien cambie el monto o la referencia por el camino.
 */
export function integritySignature(
  reference: string,
  amountInCents: number,
  currency: string,
  integritySecret: string,
): string {
  return sha256Hex(`${reference}${amountInCents}${currency}${integritySecret}`);
}

const PROPERTY_PATH = /^[a-z_]+(\.[a-z_]+){1,4}$/;
const MAX_PROPERTIES = 10;

/**
 * Checksum de un evento de Wompi: SHA-256 de los valores de las propiedades
 * que el propio evento lista (leídas dentro de `data`), seguidos del
 * timestamp y del secreto de eventos. Devuelve null si el evento no trae
 * una lista de propiedades válida.
 */
export function eventChecksum(
  event: unknown,
  eventsSecret: string,
): { expected: string; received: string } | null {
  const e = event as {
    data?: unknown;
    timestamp?: unknown;
    signature?: { properties?: unknown; checksum?: unknown };
  } | null;
  const properties = e?.signature?.properties;
  const received = e?.signature?.checksum;
  if (
    !Array.isArray(properties) ||
    properties.length === 0 ||
    properties.length > MAX_PROPERTIES ||
    !properties.every((p) => typeof p === 'string' && PROPERTY_PATH.test(p)) ||
    typeof received !== 'string' ||
    (typeof e?.timestamp !== 'number' && typeof e?.timestamp !== 'string')
  ) {
    return null;
  }
  const values = (properties as string[]).map((path) => {
    const value = path
      .split('.')
      .reduce<unknown>(
        (node, key) =>
          node !== null && typeof node === 'object'
            ? (node as Record<string, unknown>)[key]
            : undefined,
        e?.data,
      );
    if (value === undefined || value === null) return '';
    // Solo valores simples: un objeto firmado como "[object Object]" no prueba nada.
    return typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
      ? String(value)
      : null;
  });
  if (values.includes(null)) {
    return null;
  }
  return {
    expected: sha256Hex(
      `${values.join('')}${String(e?.timestamp)}${eventsSecret}`,
    ),
    received,
  };
}

/** Compara dos hex sin distinguir mayúsculas (Wompi los manda en mayúscula) y en tiempo constante. */
export function sameHex(a: string, b: string): boolean {
  const left = Buffer.from(a.toLowerCase(), 'utf8');
  const right = Buffer.from(b.toLowerCase(), 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}
