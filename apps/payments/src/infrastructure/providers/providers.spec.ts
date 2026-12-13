import { createHash, createHmac } from 'node:crypto';
import type { ResiliencePolicy } from '@nestjs/resilience';
import { signWebhook } from '@bookstore/common';
import { GatewayUnavailableError } from '../../domain/payment-provider.js';
import { SimulatorProvider } from './simulator.provider.js';
import { StripeProvider } from './stripe.provider.js';
import { WompiProvider } from './wompi/wompi.provider.js';

/** Política que solo ejecuta (sin timeout ni circuito): esos se prueban en la librería. */
const passThrough = {
  execute: (fn: (ctx: { signal: AbortSignal; attempt: number }) => unknown) =>
    Promise.resolve(fn({ signal: new AbortController().signal, attempt: 1 })),
} as unknown as ResiliencePolicy;

const PAYMENT_ID = '0a8f5c2e-6f3b-4d21-9c7e-2b1d4e5f6a70';
const ORDER_ID = '1b9f6d3f-7a4c-4e32-8d8f-3c2e5f6a7b81';
const NOW = 1_800_000_000;

type Reply = { status: number; body: unknown } | Error;
let replies: Reply[];
let requests: { url: string; init: RequestInit; body: string }[];

beforeEach(() => {
  replies = [];
  requests = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    requests.push({
      url,
      init,
      body: typeof init.body === 'string' ? init.body : '',
    });
    const reply = replies.shift() ?? { status: 500, body: null };
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve(
      new Response(JSON.stringify(reply.body), { status: reply.status }),
    );
  });
});
afterEach(() => vi.unstubAllGlobals());

const charge = (token: string, extra: object = {}) => ({
  paymentId: PAYMENT_ID,
  orderId: ORDER_ID,
  amountCents: 4_500_000,
  currency: 'COP',
  customerEmail: 'lectora@libros.co',
  paymentMethod: { token, ...extra },
});

describe('errores comunes de red', () => {
  const sim = () =>
    new SimulatorProvider(
      {
        baseUrl: 'http://sim',
        apiKey: 'k'.repeat(20),
        webhookSecret: 's'.repeat(20),
      },
      passThrough,
    );

  it.each([
    ['5xx', { status: 503, body: null }],
    ['401: nuestra llave no sirve', { status: 401, body: null }],
    ['429: nos limitaron', { status: 429, body: null }],
    ['red caída', new TypeError('fetch failed')],
  ])('%s → GatewayUnavailableError (se reintenta)', async (_, reply) => {
    replies.push(reply as Reply);
    await expect(
      sim().createCharge(charge('tok_abcdefghijklmnop')),
    ).rejects.toBeInstanceOf(GatewayUnavailableError);
  });

  it('4xx de negocio → rechazo definitivo con el código de la pasarela', async () => {
    replies.push({ status: 402, body: { error: 'card_declined' } });
    expect(await sim().createCharge(charge('tok_abcdefghijklmnop'))).toEqual({
      kind: 'rejected',
      code: 'card_declined',
    });
  });

  it('el simulador recibe el id del pago como Idempotency-Key', async () => {
    replies.push({
      status: 201,
      body: {
        id: 'ch_1',
        status: 'processing',
        amountCents: 4_500_000,
        currency: 'COP',
        failureCode: null,
        metadata: { paymentId: PAYMENT_ID, orderId: ORDER_ID },
      },
    });
    expect(await sim().createCharge(charge('tok_abcdefghijklmnop'))).toEqual({
      kind: 'pending',
      chargeId: 'ch_1',
    });
    expect(new Headers(requests[0].init.headers).get('idempotency-key')).toBe(
      PAYMENT_ID,
    );
  });
});

describe('Wompi', () => {
  const config = {
    baseUrl: 'https://sandbox.wompi.co/v1',
    publicKey: 'pub_test_abcdefgh',
    privateKey: 'prv_test_abcdefgh',
    eventsSecret: 'test_events_abcdefgh',
    integritySecret: 'test_integrity_abcdefgh',
  };
  const wompi = () => new WompiProvider(config, passThrough);
  const acceptance = {
    acceptanceToken: 'a'.repeat(40),
    personalDataAuthToken: 'p'.repeat(40),
  };
  const tx = (status: string, extra: object = {}) => ({
    id: '1234-1610641025-49201',
    status,
    reference: PAYMENT_ID,
    amount_in_cents: 4_500_000,
    ...extra,
  });

  it('cobra con la referencia = id del pago y la firma de integridad', async () => {
    replies.push({ status: 201, body: { data: tx('PENDING') } });
    expect(
      await wompi().createCharge(charge('tok_test_1_abcdef', acceptance)),
    ).toEqual({
      kind: 'pending',
      chargeId: '1234-1610641025-49201',
    });
    const body = JSON.parse(requests[0].body) as Record<string, unknown>;
    expect(body).toMatchObject({
      reference: PAYMENT_ID,
      amount_in_cents: 4_500_000,
      currency: 'COP',
      acceptance_token: acceptance.acceptanceToken,
      accept_personal_auth: acceptance.personalDataAuthToken,
      payment_method: {
        type: 'CARD',
        token: 'tok_test_1_abcdef',
        installments: 1,
      },
    });
    const expected = createHash('sha256')
      .update(`${PAYMENT_ID}4500000COP${config.integritySecret}`)
      .digest('hex');
    expect(body.signature).toBe(expected);
    expect(new Headers(requests[0].init.headers).get('authorization')).toBe(
      `Bearer ${config.privateKey}`,
    );
  });

  it('sin aceptar términos no se intenta cobrar', async () => {
    expect(await wompi().createCharge(charge('tok_test_1_abcdef'))).toEqual({
      kind: 'rejected',
      code: 'acceptance_required',
    });
    expect(requests).toHaveLength(0);
  });

  it('referencia ya usada (reintento de un cobro que sí llegó) → espera el evento', async () => {
    replies.push({
      status: 422,
      body: {
        error: {
          type: 'INPUT_VALIDATION_ERROR',
          messages: { reference: ['La referencia ya ha sido usada'] },
        },
      },
    });
    expect(
      await wompi().createCharge(charge('tok_test_1_abcdef', acceptance)),
    ).toEqual({
      kind: 'pending',
      chargeId: null,
    });
  });

  const signedEvent = (transaction: object, secret = config.eventsSecret) => {
    const t = transaction as {
      id: string;
      status: string;
      amount_in_cents: number;
    };
    const timestamp = NOW;
    const checksum = createHash('sha256')
      .update(`${t.id}${t.status}${t.amount_in_cents}${timestamp}${secret}`)
      .digest('hex')
      .toUpperCase();
    return JSON.stringify({
      event: 'transaction.updated',
      data: { transaction },
      environment: 'test',
      signature: {
        properties: [
          'transaction.id',
          'transaction.status',
          'transaction.amount_in_cents',
        ],
        checksum,
      },
      timestamp,
    });
  };

  it('evento APPROVED firmado → cobro exitoso del pago de la referencia', () => {
    const result = wompi().parseWebhook({
      rawBody: signedEvent(tx('APPROVED')),
      headers: {},
      nowSeconds: NOW,
    });
    expect(result).toEqual({
      kind: 'valid',
      notifications: [
        {
          type: 'charge',
          eventId: 'wompi:1234-1610641025-49201:APPROVED',
          paymentId: PAYMENT_ID,
          chargeId: '1234-1610641025-49201',
          amountCents: 4_500_000,
          outcome: 'succeeded',
          failureCode: null,
        },
      ],
    });
  });

  it('evento VOIDED → devolución exitosa', () => {
    const result = wompi().parseWebhook({
      rawBody: signedEvent(tx('VOIDED')),
      headers: {},
      nowSeconds: NOW,
    });
    expect(result.kind === 'valid' && result.notifications[0]).toMatchObject({
      type: 'refund',
      outcome: 'succeeded',
    });
  });

  it('evento firmado con otro secreto → inválido', () => {
    const result = wompi().parseWebhook({
      rawBody: signedEvent(tx('APPROVED'), 'test_events_otro'),
      headers: {},
      nowSeconds: NOW,
    });
    expect(result).toEqual({ kind: 'invalid', reason: 'mismatch' });
  });

  it('referencia que no es nuestra → se acepta (200) pero no se aplica', () => {
    const result = wompi().parseWebhook({
      rawBody: signedEvent(tx('APPROVED', { reference: 'OTRA-TIENDA-1' })),
      headers: {},
      nowSeconds: NOW,
    });
    expect(result).toEqual({ kind: 'valid', notifications: [] });
  });

  it('la devolución es una anulación (void) de la transacción', async () => {
    replies.push({ status: 200, body: { data: {} } });
    expect(
      await wompi().refund({
        paymentId: PAYMENT_ID,
        orderId: ORDER_ID,
        chargeId: 'tx-1',
        amountCents: 4_500_000,
      }),
    ).toEqual({ kind: 'pending', refundId: 'tx-1:void' });
    expect(requests[0].url).toBe(`${config.baseUrl}/transactions/tx-1/void`);
  });

  it('configuración de checkout: términos y datos personales con sus enlaces', async () => {
    const doc = (n: string) => ({
      acceptance_token: n.repeat(30),
      permalink: `https://wompi.co/${n}.pdf`,
    });
    replies.push({
      status: 200,
      body: {
        data: {
          presigned_acceptance: doc('a'),
          presigned_personal_data_auth: doc('p'),
        },
      },
    });
    const result = await wompi().checkoutConfig();
    expect(result.acceptance?.endUserPolicy.permalink).toBe(
      'https://wompi.co/a.pdf',
    );
    expect(
      new Headers(requests[0].init.headers).get('x-merchant-public-key'),
    ).toBe(config.publicKey);
  });
});

describe('Stripe', () => {
  const config = {
    apiUrl: 'https://api.stripe.com',
    secretKey: 'sk_test_abcdefgh',
    publishableKey: 'pk_test_abcdefgh',
    webhookSecret: 'whsec_abcdefgh',
  };
  const stripe = () => new StripeProvider(config, passThrough);

  it('confirma en la misma llamada: aprobado al instante, con Idempotency-Key', async () => {
    replies.push({ status: 200, body: { id: 'pi_1', status: 'succeeded' } });
    expect(await stripe().createCharge(charge('pm_card_visa'))).toEqual({
      kind: 'settled',
      chargeId: 'pi_1',
      succeeded: true,
      failureCode: null,
    });
    const form = new URLSearchParams(requests[0].body);
    expect(form.get('currency')).toBe('cop');
    expect(form.get('metadata[payment_id]')).toBe(PAYMENT_ID);
    expect(new Headers(requests[0].init.headers).get('idempotency-key')).toBe(
      `charge-${PAYMENT_ID}`,
    );
  });

  it('tarjeta rechazada (402) → resultado definitivo con el motivo', async () => {
    replies.push({
      status: 402,
      body: {
        error: {
          type: 'card_error',
          code: 'card_declined',
          decline_code: 'insufficient_funds',
          payment_intent: { id: 'pi_2' },
        },
      },
    });
    expect(
      await stripe().createCharge(
        charge('pm_card_visa_chargeDeclinedInsufficientFunds'),
      ),
    ).toEqual({
      kind: 'settled',
      chargeId: 'pi_2',
      succeeded: false,
      failureCode: 'insufficient_funds',
    });
  });

  it('un token de otra pasarela se rechaza sin llamar a Stripe', async () => {
    expect(await stripe().createCharge(charge('tok_abcdefghijklmnop'))).toEqual(
      { kind: 'rejected', code: 'invalid_token' },
    );
    expect(requests).toHaveLength(0);
  });

  const stripeEvent = (type: string, object: object) =>
    JSON.stringify({ id: 'evt_1', type, data: { object } });

  it('webhook firmado (varias firmas v1) → notificación', () => {
    const raw = stripeEvent('payment_intent.succeeded', {
      id: 'pi_1',
      amount: 4_500_000,
      metadata: { payment_id: PAYMENT_ID },
    });
    const good = signWebhook(config.webhookSecret, raw, NOW);
    const header = `t=${NOW},v1=${'0'.repeat(64)},${good.split(',')[1]}`;
    const result = stripe().parseWebhook({
      rawBody: raw,
      headers: { 'stripe-signature': header },
      nowSeconds: NOW,
    });
    expect(result.kind === 'valid' && result.notifications[0]).toMatchObject({
      type: 'charge',
      paymentId: PAYMENT_ID,
      outcome: 'succeeded',
    });
  });

  it('webhook con firma vieja (más de 5 min) → inválido', () => {
    const raw = stripeEvent('payment_intent.succeeded', {
      id: 'pi_1',
      amount: 1,
      metadata: { payment_id: PAYMENT_ID },
    });
    const sig = `t=${NOW - 600},v1=${createHmac('sha256', config.webhookSecret)
      .update(`${NOW - 600}.${raw}`)
      .digest('hex')}`;
    expect(
      stripe().parseWebhook({
        rawBody: raw,
        headers: { 'stripe-signature': sig },
        nowSeconds: NOW,
      }),
    ).toEqual({
      kind: 'invalid',
      reason: 'expired',
    });
  });

  it('eventos que no nos interesan se aceptan sin notificaciones', () => {
    const raw = stripeEvent('customer.created', { id: 'cus_1', metadata: {} });
    const result = stripe().parseWebhook({
      rawBody: raw,
      headers: {
        'stripe-signature': signWebhook(config.webhookSecret, raw, NOW),
      },
      nowSeconds: NOW,
    });
    expect(result).toEqual({ kind: 'valid', notifications: [] });
  });

  it('devolución: refund.updated succeeded → devolución exitosa', () => {
    const raw = stripeEvent('refund.updated', {
      id: 're_1',
      status: 'succeeded',
      metadata: { payment_id: PAYMENT_ID },
    });
    const result = stripe().parseWebhook({
      rawBody: raw,
      headers: {
        'stripe-signature': signWebhook(config.webhookSecret, raw, NOW),
      },
      nowSeconds: NOW,
    });
    expect(result.kind === 'valid' && result.notifications[0]).toMatchObject({
      type: 'refund',
      refundId: 're_1',
      outcome: 'succeeded',
    });
  });
});
