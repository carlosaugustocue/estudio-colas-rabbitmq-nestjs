import { randomUUID } from 'node:crypto';
import type {
  ChargePaymentCommand,
  MessageMetadata,
  WebhookEvent,
} from '@bookstore/contracts';
import { GatewayUnavailableError } from './ports.js';
import { PaymentsService } from './payments.service.js';
import {
  FakeGateway,
  InMemoryPayments,
  RecordingPaymentEvents,
} from './testing/fakes.js';

const meta: MessageMetadata = {
  messageId: 'cmd-1',
  correlationId: 'pedido-abc',
  producer: 'orders',
  occurredAt: '2026-06-01T10:00:00.000Z',
  schemaVersion: 1,
};

const command = (): ChargePaymentCommand => ({
  orderId: randomUUID(),
  customerId: randomUUID(),
  amountCents: 4_500_000,
  currency: 'COP',
  paymentToken: 'tok_abcdefghijklmnop1234',
});

function setup() {
  const payments = new InMemoryPayments();
  const gateway = new FakeGateway();
  const events = new RecordingPaymentEvents();
  return {
    service: new PaymentsService(payments, gateway, events),
    payments,
    gateway,
    events,
  };
}

const webhook = (
  paymentId: string,
  orderId: string,
  overrides: Partial<WebhookEvent> & { amountCents?: number } = {},
): WebhookEvent => ({
  id: overrides.id ?? 'evt_1',
  type: overrides.type ?? 'charge.succeeded',
  created: 1_800_000_000,
  data: {
    id: 'ch_test',
    status: overrides.type === 'charge.failed' ? 'failed' : 'succeeded',
    amountCents: overrides.amountCents ?? 4_500_000,
    currency: 'COP',
    failureCode:
      overrides.type === 'charge.failed' ? 'insufficient_funds' : null,
    metadata: { paymentId, orderId },
  },
});

describe('PaymentsService.charge', () => {
  it('crea el pago, lo manda a la pasarela con su id como Idempotency-Key y queda PROCESSING', async () => {
    const s = setup();
    expect(await s.service.charge(command(), meta)).toBe('sent-to-gateway');

    const [payment] = s.payments.rows.values();
    expect(payment).toMatchObject({
      status: 'PROCESSING',
      providerChargeId: 'ch_test',
    });
    expect(s.gateway.requests[0].paymentId).toBe(payment.id);
    expect(s.events.published).toHaveLength(0); // el resultado llega después, por webhook
  });

  it('el mismo comando repetido no vuelve a llamar a la pasarela', async () => {
    const s = setup();
    const cmd = command();
    await s.service.charge(cmd, meta);
    expect(await s.service.charge(cmd, { ...meta, messageId: 'cmd-2' })).toBe(
      'duplicate',
    );
    expect(s.gateway.requests).toHaveLength(1);
    expect(s.payments.rows.size).toBe(1);
  });

  it('pasarela caída: lanza para reintentar, y el reintento usa el mismo pago (misma Idempotency-Key)', async () => {
    const s = setup();
    const cmd = command();
    s.gateway.next = 'unavailable';
    await expect(s.service.charge(cmd, meta)).rejects.toBeInstanceOf(
      GatewayUnavailableError,
    );

    s.gateway.next = { kind: 'accepted', chargeId: 'ch_2' };
    await s.service.charge(cmd, meta);
    expect(new Set(s.gateway.requests.map((r) => r.paymentId)).size).toBe(1);
  });

  it('rechazo directo de la pasarela (ej. token inválido) → FAILED y payment.failed', async () => {
    const s = setup();
    s.gateway.next = { kind: 'rejected', code: 'invalid_token' };
    expect(await s.service.charge(command(), meta)).toBe('rejected-by-gateway');
    expect(s.events.published[0]).toMatchObject({
      event: 'payment.failed',
      payload: { reason: 'invalid_token' },
      trace: { correlationId: 'pedido-abc' },
    });
  });
});

describe('PaymentsService.onGatewayEvent', () => {
  async function processing(s: ReturnType<typeof setup>) {
    await s.service.charge(command(), meta);
    return [...s.payments.rows.values()][0];
  }

  it('charge.succeeded → SUCCEEDED y payment.succeeded con el correlationId del pedido', async () => {
    const s = setup();
    const payment = await processing(s);
    expect(
      await s.service.onGatewayEvent(webhook(payment.id, payment.orderId)),
    ).toBe('applied');
    expect(s.events.published[0]).toMatchObject({
      event: 'payment.succeeded',
      payload: { orderId: payment.orderId, amountCents: 4_500_000 },
      trace: { correlationId: 'pedido-abc', causationId: 'evt_1' },
    });
  });

  it('charge.failed → FAILED y payment.failed con el motivo de la pasarela', async () => {
    const s = setup();
    const payment = await processing(s);
    await s.service.onGatewayEvent(
      webhook(payment.id, payment.orderId, { type: 'charge.failed' }),
    );
    expect(s.events.published[0]).toMatchObject({
      event: 'payment.failed',
      payload: { reason: 'insufficient_funds' },
    });
  });

  it('webhook duplicado: se ignora, no se anuncia dos veces', async () => {
    const s = setup();
    const payment = await processing(s);
    const event = webhook(payment.id, payment.orderId);
    await s.service.onGatewayEvent(event);
    expect(await s.service.onGatewayEvent(event)).toBe('duplicate');
    expect(s.events.names()).toEqual(['payment.succeeded']);
  });

  it('un monto distinto al del pago se ignora', async () => {
    const s = setup();
    const payment = await processing(s);
    const result = await s.service.onGatewayEvent(
      webhook(payment.id, payment.orderId, { amountCents: 1 }),
    );
    expect(result).toBe('amount-mismatch');
    expect(s.events.published).toHaveLength(0);
  });

  it('un pago ya aprobado no se puede volver a cambiar con otro evento', async () => {
    const s = setup();
    const payment = await processing(s);
    await s.service.onGatewayEvent(webhook(payment.id, payment.orderId));
    const late = await s.service.onGatewayEvent(
      webhook(payment.id, payment.orderId, {
        id: 'evt_2',
        type: 'charge.failed',
      }),
    );
    expect(late).toBe('already-final');
    expect(s.payments.rows.get(payment.id)?.status).toBe('SUCCEEDED');
  });

  it('webhook de un pago desconocido → unknown', async () => {
    const s = setup();
    expect(
      await s.service.onGatewayEvent(webhook(randomUUID(), randomUUID())),
    ).toBe('unknown');
  });
});
