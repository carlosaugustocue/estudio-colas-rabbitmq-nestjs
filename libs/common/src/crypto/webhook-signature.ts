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

const HEADER_PATTERN = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/;

export function verifyWebhookSignature(
  secret: string,
  header: string | undefined,
  rawBody: string,
  nowSeconds: number,
  toleranceSeconds: number,
): SignatureCheck {
  const match = HEADER_PATTERN.exec(header ?? '');
  if (!match) {
    return 'malformed';
  }
  const timestamp = Number(match[1]);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    return 'expired';
  }
  const expected = Buffer.from(
    signWebhook(secret, rawBody, timestamp).split('v1=')[1],
    'hex',
  );
  const received = Buffer.from(match[2], 'hex');
  // Comparación en tiempo constante: no revela cuántos bytes coinciden.
  return timingSafeEqual(expected, received) ? 'valid' : 'mismatch';
}
