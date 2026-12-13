import { signWebhook, verifyWebhookSignature } from './webhook-signature.js';

const SECRET = 'secreto-de-prueba-0123456789';
const BODY = '{"id":"evt_1","type":"charge.succeeded"}';
const NOW = 1_800_000_000;

describe('firma de webhooks', () => {
  it('acepta una firma correcta y reciente', () => {
    const header = signWebhook(SECRET, BODY, NOW);
    expect(verifyWebhookSignature(SECRET, header, BODY, NOW + 10, 300)).toBe(
      'valid',
    );
  });

  it('rechaza un cuerpo alterado', () => {
    const header = signWebhook(SECRET, BODY, NOW);
    expect(
      verifyWebhookSignature(
        SECRET,
        header,
        BODY.replace('succeeded', 'failed'),
        NOW,
        300,
      ),
    ).toBe('mismatch');
  });

  it('rechaza otra clave', () => {
    const header = signWebhook('otra-clave-cualquiera-xyz', BODY, NOW);
    expect(verifyWebhookSignature(SECRET, header, BODY, NOW, 300)).toBe(
      'mismatch',
    );
  });

  it('rechaza una firma vieja (replay) aunque sea auténtica', () => {
    const header = signWebhook(SECRET, BODY, NOW - 301);
    expect(verifyWebhookSignature(SECRET, header, BODY, NOW, 300)).toBe(
      'expired',
    );
  });

  it('rechaza cabeceras ausentes o mal formadas', () => {
    expect(verifyWebhookSignature(SECRET, undefined, BODY, NOW, 300)).toBe(
      'malformed',
    );
    expect(verifyWebhookSignature(SECRET, 't=1,v1=zz', BODY, NOW, 300)).toBe(
      'malformed',
    );
  });

  it('acepta varias firmas v1 (rotación de secreto) y entradas desconocidas', () => {
    const good = signWebhook(SECRET, BODY, NOW).split(',')[1];
    const header = `t=${NOW},v1=${'0'.repeat(64)},${good},v0=abc`;
    expect(verifyWebhookSignature(SECRET, header, BODY, NOW, 300)).toBe(
      'valid',
    );
  });

  it('rechaza cabeceras sin v1 o con t repetido', () => {
    expect(
      verifyWebhookSignature(SECRET, `t=${NOW},v0=abc`, BODY, NOW, 300),
    ).toBe('malformed');
    const good = signWebhook(SECRET, BODY, NOW);
    expect(
      verifyWebhookSignature(SECRET, `${good},t=${NOW}`, BODY, NOW, 300),
    ).toBe('malformed');
  });
});
