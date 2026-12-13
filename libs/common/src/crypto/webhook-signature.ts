import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Firma de webhooks al estilo Stripe. Cabecera: `t=<unix>,v1=<hex>`, donde
 * v1 = HMAC-SHA256(secreto, `${t}.${cuerpo}`). La marca de tiempo va dentro
 * de lo firmado: un atacante no puede reutilizar una petición vieja (replay)
 * cambiándole la hora.
 */
export function signWebhook(
  secret: string,
  rawBody: string,
  timestampSeconds: number,
): string {
  const digest = createHmac('sha256', secret)
    .update(`${timestampSeconds}.${rawBody}`)
    .digest('hex');
  return `t=${timestampSeconds},v1=${digest}`;
}

export type SignatureCheck = 'valid' | 'malformed' | 'expired' | 'mismatch';

const TIMESTAMP = /^\d{1,12}$/;
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const MAX_HEADER_LENGTH = 2048;

/**
 * Lee `t=…,v1=…[,v1=…][,v0=…]`. Stripe manda varias firmas v1 mientras se
 * rota el secreto, y entradas que no conocemos (v0): se aceptan e ignoran.
 */
function parseHeader(
  header: string,
): { timestamp: number; signatures: Buffer[] } | null {
  if (header.length > MAX_HEADER_LENGTH) return null;
  let timestamp: number | null = null;
  const signatures: Buffer[] = [];
  for (const part of header.split(',')) {
    const separator = part.indexOf('=');
    if (separator <= 0) return null;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === 't') {
      if (!TIMESTAMP.test(value) || timestamp !== null) return null;
      timestamp = Number(value);
    } else if (key === 'v1' && HEX_SHA256.test(value)) {
      signatures.push(Buffer.from(value, 'hex'));
    }
  }
  return timestamp === null || signatures.length === 0
    ? null
    : { timestamp, signatures };
}

export function verifyWebhookSignature(
  secret: string,
  header: string | undefined,
  rawBody: string,
  nowSeconds: number,
  toleranceSeconds: number,
): SignatureCheck {
  const parsed = parseHeader(header ?? '');
  if (!parsed) {
    return 'malformed';
  }
  if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) {
    return 'expired';
  }
  const expected = createHmac('sha256', secret)
    .update(`${parsed.timestamp}.${rawBody}`)
    .digest();
  // Comparación en tiempo constante: no revela cuántos bytes coinciden.
  return parsed.signatures.some((s) => timingSafeEqual(expected, s))
    ? 'valid'
    : 'mismatch';
}
