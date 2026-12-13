import {
  eventChecksum,
  integritySignature,
  sameHex,
} from './wompi-signatures.js';

// Datos de ejemplo de la documentación de Wompi (secretos de ejemplo, no reales).
// Las cadenas concatenadas son las de la documentación y sus SHA-256 se
// calcularon aparte. Ojo: el checksum de evento impreso en la página
// (3476DD…) no corresponde a su propia cadena; es solo ilustrativo.
describe('firmas de Wompi', () => {
  it('firma de integridad: referencia + monto + moneda + secreto', () => {
    expect(
      integritySignature(
        'sk8-438k4-xmxm392-sn2m2',
        490_000,
        'COP',
        'prod_integrity_Z5mMke9x0k8gpErbDqwrJXMqsI6SFli6',
      ),
    ).toBe('37c8407747e595535433ef8f6a811d853cd943046624a0ec04662b17bbf33bf5');
  });

  const event = {
    event: 'transaction.updated',
    data: {
      transaction: {
        id: '1234-1610641025-49201',
        status: 'APPROVED',
        amount_in_cents: 4_490_000,
      },
    },
    signature: {
      properties: [
        'transaction.id',
        'transaction.status',
        'transaction.amount_in_cents',
      ],
      checksum:
        '5A18EC5E8FDB7DF463E9F94774CBA8F583BA21BD04A09CEFF2EA68A4BC0AEFBE',
    },
    timestamp: 1_530_291_411,
  };
  const SECRET = 'prod_events_OcHnIzeBl5socpwByQ4hA52Em3USQ93Z';

  it('checksum de evento, comparado sin distinguir mayúsculas', () => {
    const result = eventChecksum(event, SECRET);
    expect(result).not.toBeNull();
    expect(sameHex(result!.expected, result!.received)).toBe(true);
  });

  it('un monto alterado ya no coincide', () => {
    const tampered = structuredClone(event);
    tampered.data.transaction.amount_in_cents = 100;
    const result = eventChecksum(tampered, SECRET)!;
    expect(sameHex(result.expected, result.received)).toBe(false);
  });

  it('rechaza listas de propiedades sospechosas o ausentes', () => {
    const withProps = (properties: unknown) => ({
      ...event,
      signature: { ...event.signature, properties },
    });
    expect(eventChecksum(withProps(['__proto__']), SECRET)).toBeNull();
    expect(eventChecksum(withProps([]), SECRET)).toBeNull();
    expect(
      eventChecksum({ ...event, signature: { checksum: 'x' } }, SECRET),
    ).toBeNull();
    expect(eventChecksum(null, SECRET)).toBeNull();
    const nested = structuredClone(event) as unknown as {
      data: { transaction: { status: unknown } };
    };
    nested.data.transaction.status = { a: 1 };
    expect(eventChecksum(nested, SECRET)).toBeNull();
  });
});
