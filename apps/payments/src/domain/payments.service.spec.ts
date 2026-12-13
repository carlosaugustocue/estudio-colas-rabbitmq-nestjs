import { passthroughUnitOfWork } from '@bookstore/common';
import { randomUUID } from 'node:crypto';
import type {
  ChargePaymentCommand,
  MessageMetadata,
} from '@bookstore/contracts';
import { GatewayUnavailableError } from './payment-provider.js';
import { PaymentsService } from './payments.service.js';
import { ReconciliationService } from './reconciliation.service.js';
import {
  FakeProvider,
  FakeRegistry,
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
const FIRST = { attempt: 1, isFinalAttempt: false };
const LAST = { attempt: 4, isFinalAttempt: true };
const AMOUNT = 4_500_000;

const command = (): ChargePaymentCommand => ({
  orderId: randomUUID(),
  customerId: randomUUID(),
  customerEmail: 'lectora@libros.co',
  amountCents: AMOUNT,
  currency: 'COP',
  paymentMethod: { token: 'tok_abcdefghijklmnop1234' },
});

function setup(activeName: 'simulator' | 'stripe' = 'simulator') {
  const payments = new InMemoryPayments();
  const provider = new FakeProvider(activeName);
  const events = new RecordingPaymentEvents();
  const registry = new FakeRegistry(provider);
  const service = new PaymentsService(
    payments,
    registry,
    events,
    passthroughUnitOfWork,
  );
  const reconciliation = new ReconciliationService(payments, registry, service);
  return { service, reconciliation, payments, provider, events };
}

type Setup = ReturnType<typeof setup>;
const only = (s: Setup) => [...s.payments.rows.values()][0];

const chargeNotification = (
  paymentId: string,
  outcome: 'succeeded' | 'failed',
  eventId = 'evt_1',
) => ({
  type: 'charge' as const,
  eventId,
  paymentId,
  chargeId: 'ch_1',
  amountCents: AMOUNT,
  outcome,
  failureCode: outcome === 'failed' ? 'insufficient_funds' : null,
});

async function paid(s: Setup) {
  const cmd = command();
  await s.service.charge(cmd, meta, FIRST);
  await s.service.onNotification(chargeNotification(only(s).id, 'succeeded'));
  s.events.published.length = 0;
  return { cmd, payment: only(s) };
}

describe('cobro', () => {
  it('pasarela asíncrona (Wompi, simulador): queda PROCESSING y espera el webhook', async () => {
    const s = setup();
    expect(await s.service.charge(command(), meta, FIRST)).toBe(
      'sent-to-gateway',
    );
    expect(only(s)).toMatchObject({
      status: 'PROCESSING',
      providerChargeId: 'ch_1',
      provider: 'simulator',
    });
    expect(s.provider.charges[0]).toMatchObject({
      paymentId: only(s).id,
      customerEmail: 'lectora@libros.co',
    });
    expect(s.events.published).toHaveLength(0);
  });

  it('pasarela síncrona (Stripe): el resultado se aplica y se anuncia de inmediato', async () => {
    const s = setup('stripe');
    s.provider.nextCharge = {
      kind: 'settled',
      chargeId: 'pi_1',
      succeeded: true,
      failureCode: null,
    };
    expect(await s.service.charge(command(), meta, FIRST)).toBe('charged');
    expect(only(s).status).toBe('SUCCEEDED');
    expect(s.events.names()).toEqual(['payment.succeeded']);
  });

  it('el webhook que llega después de una respuesta síncrona se ignora', async () => {
    const s = setup('stripe');
    s.provider.nextCharge = {
      kind: 'settled',
      chargeId: 'pi_1',
      succeeded: false,
      failureCode: 'card_declined',
    };
    await s.service.charge(command(), meta, FIRST);
    expect(
      await s.service.onNotification(
        chargeNotification(only(s).id, 'failed', 'evt_stripe'),
      ),
    ).toBe('already-final');
    expect(s.events.names()).toEqual(['payment.failed']);
  });

  it('el mismo comando repetido no vuelve a llamar a la pasarela', async () => {
    const s = setup();
    const cmd = command();
    await s.service.charge(cmd, meta, FIRST);
    expect(await s.service.charge(cmd, meta, FIRST)).toBe('duplicate');
    expect(s.provider.charges).toHaveLength(1);
  });

  it('pasarela caída: lanza para reintentar con espera, con el mismo pago', async () => {
    const s = setup();
    const cmd = command();
    s.provider.nextCharge = 'unavailable';
    await expect(s.service.charge(cmd, meta, FIRST)).rejects.toBeInstanceOf(
      GatewayUnavailableError,
    );
    s.provider.nextCharge = { kind: 'pending', chargeId: 'ch_1' };
    await s.service.charge(cmd, meta, { attempt: 2, isFinalAttempt: false });
    expect(new Set(s.provider.charges.map((c) => c.paymentId)).size).toBe(1);
  });

  it('en el último intento con la pasarela caída, se rinde: FAILED gateway_unavailable y payment.failed', async () => {
    const s = setup();
    s.provider.nextCharge = 'unavailable';
    expect(await s.service.charge(command(), meta, LAST)).toBe('gave-up');
    expect(only(s)).toMatchObject({
      status: 'FAILED',
      failureCode: 'gateway_unavailable',
    });
    expect(s.events.names()).toEqual(['payment.failed']);
  });

  it('si después la pasarela avisa que sí cobró, manda la pasarela: SUCCEEDED y payment.succeeded', async () => {
    const s = setup();
    s.provider.nextCharge = 'unavailable';
    await s.service.charge(command(), meta, LAST);
    expect(
      await s.service.onNotification(
        chargeNotification(only(s).id, 'succeeded'),
      ),
    ).toBe('applied');
    expect(s.events.names()).toEqual(['payment.failed', 'payment.succeeded']);
  });

  it('rechazo directo (token inválido) → FAILED con el código de la pasarela', async () => {
    const s = setup();
    s.provider.nextCharge = { kind: 'rejected', code: 'invalid_token' };
    await s.service.charge(command(), meta, FIRST);
    expect(s.events.published[0]).toMatchObject({
      event: 'payment.failed',
      payload: { reason: 'invalid_token' },
      trace: { correlationId: 'pedido-abc' },
    });
  });

  it('webhook duplicado y monto que no coincide se ignoran', async () => {
    const s = setup();
    await s.service.charge(command(), meta, FIRST);
    const n = chargeNotification(only(s).id, 'succeeded');
    await s.service.onNotification(n);
    expect(await s.service.onNotification(n)).toBe('duplicate');
    expect(
      await s.service.onNotification({
        ...n,
        eventId: 'evt_2',
        amountCents: 1,
      }),
    ).toBe('amount-mismatch');
    expect(s.events.names()).toEqual(['payment.succeeded']);
  });
});

describe('devolución', () => {
  it('pasarela que devuelve al instante → REFUNDED y payment.refunded', async () => {
    const s = setup();
    const { cmd } = await paid(s);
    s.provider.nextRefund = { kind: 'succeeded', refundId: 're_9' };
    expect(
      await s.service.refund(
        { orderId: cmd.orderId, reason: 'Cancelado' },
        meta,
        FIRST,
      ),
    ).toBe('refunded');
    expect(only(s)).toMatchObject({ status: 'REFUNDED', refundId: 're_9' });
    expect(s.provider.refunds[0]).toMatchObject({
      chargeId: 'ch_1',
      amountCents: AMOUNT,
    });
    expect(s.events.names()).toEqual(['payment.refunded']);
  });

  it('devolución asíncrona: REFUND_PENDING hasta que llega la notificación', async () => {
    const s = setup();
    const { cmd, payment } = await paid(s);
    await s.service.refund(
      { orderId: cmd.orderId, reason: 'Cancelado' },
      meta,
      FIRST,
    );
    expect(only(s).status).toBe('REFUND_PENDING');
    await s.service.onNotification({
      type: 'refund',
      eventId: 'evt_r',
      paymentId: payment.id,
      refundId: 're_1',
      outcome: 'succeeded',
      reason: null,
    });
    expect(s.events.names()).toEqual(['payment.refunded']);
  });

  it('dos comandos de devolución iguales solo devuelven una vez', async () => {
    const s = setup();
    const { cmd } = await paid(s);
    await s.service.refund({ orderId: cmd.orderId, reason: 'x' }, meta, FIRST);
    expect(
      await s.service.refund(
        { orderId: cmd.orderId, reason: 'x' },
        meta,
        FIRST,
      ),
    ).toBe('nothing-to-refund:REFUND_PENDING');
    expect(s.provider.refunds).toHaveLength(1);
  });

  it('pasarela caída: suelta el reclamo y lanza para reintentar', async () => {
    const s = setup();
    const { cmd } = await paid(s);
    s.provider.nextRefund = 'unavailable';
    await expect(
      s.service.refund({ orderId: cmd.orderId, reason: 'x' }, meta, FIRST),
    ).rejects.toBeInstanceOf(GatewayUnavailableError);
    expect(only(s).status).toBe('SUCCEEDED');
  });

  it('en el último intento → REFUND_FAILED y payment.refund-failed (revisión manual)', async () => {
    const s = setup();
    const { cmd } = await paid(s);
    s.provider.nextRefund = 'unavailable';
    expect(
      await s.service.refund({ orderId: cmd.orderId, reason: 'x' }, meta, LAST),
    ).toBe('refund-failed');
    expect(only(s).status).toBe('REFUND_FAILED');
    expect(s.events.names()).toEqual(['payment.refund-failed']);
  });

  it('no se devuelve lo que no se cobró', async () => {
    const s = setup();
    expect(
      await s.service.refund(
        { orderId: randomUUID(), reason: 'x' },
        meta,
        FIRST,
      ),
    ).toBe('no-payment');
    s.provider.nextCharge = { kind: 'rejected', code: 'invalid_token' };
    const cmd = command();
    await s.service.charge(cmd, meta, FIRST);
    expect(
      await s.service.refund(
        { orderId: cmd.orderId, reason: 'x' },
        meta,
        FIRST,
      ),
    ).toBe('nothing-to-refund:FAILED');
    expect(s.provider.refunds).toHaveLength(0);
  });
});

describe('conciliación', () => {
  it('un pago PROCESSING sin webhook se resuelve preguntándole a la pasarela', async () => {
    const s = setup();
    await s.service.charge(command(), meta, FIRST);
    s.provider.chargeLookup = { status: 'succeeded' };
    const report = await s.reconciliation.reconcile(
      new Date(Date.now() + 1000),
    );
    expect(report).toEqual({ checked: 1, resolved: 1 });
    expect(only(s).status).toBe('SUCCEEDED');
    expect(s.events.names()).toEqual(['payment.succeeded']);
  });

  it('si la pasarela sigue sin decidir, se deja para la próxima vuelta', async () => {
    const s = setup();
    await s.service.charge(command(), meta, FIRST);
    expect(
      await s.reconciliation.reconcile(new Date(Date.now() + 1000)),
    ).toEqual({ checked: 1, resolved: 0 });
    expect(only(s).status).toBe('PROCESSING');
  });

  it('una devolución pendiente también se concilia', async () => {
    const s = setup();
    const { cmd } = await paid(s);
    await s.service.refund({ orderId: cmd.orderId, reason: 'x' }, meta, FIRST);
    s.provider.refundLookup = { status: 'succeeded' };
    await s.reconciliation.reconcile(new Date(Date.now() + 1000));
    expect(only(s).status).toBe('REFUNDED');
  });

  it('solo mira los que llevan esperando más del umbral', async () => {
    const s = setup();
    await s.service.charge(command(), meta, FIRST);
    expect(
      await s.reconciliation.reconcile(new Date(Date.now() - 60_000)),
    ).toEqual({ checked: 0, resolved: 0 });
  });
});
