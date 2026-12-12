import { randomUUID } from 'node:crypto';
import type { Actor, MessageMetadata, Order } from '@bookstore/contracts';
import { CheckoutSagaService } from './checkout-saga.service.js';
import { OrdersService } from './orders.service.js';
import { InMemoryOrders, RecordingMessenger } from './testing/fakes.js';

const customer: Actor = { id: randomUUID(), role: 'CUSTOMER' };
const otherCustomer: Actor = { id: randomUUID(), role: 'CUSTOMER' };
const admin: Actor = { id: randomUUID(), role: 'ADMIN' };
const TOKEN = 'tok_abcdefghijklmnop1234';

const meta = (messageId: string): MessageMetadata => ({
  messageId,
  correlationId: 'otro-correlation',
  producer: 'inventory',
  occurredAt: '2026-06-01T10:00:00.000Z',
  schemaVersion: 1,
});

async function setup() {
  const repo = new InMemoryOrders();
  const messenger = new RecordingMessenger();
  const orders = new OrdersService(repo, messenger);
  const saga = new CheckoutSagaService(repo, messenger);
  const bookId = randomUUID();
  await repo.applyBookSnapshot({
    bookId,
    isbn: '9780307474728',
    title: 'Cien años de soledad',
    priceCents: 4_500_000,
    categories: [],
    active: true,
    version: 1,
    changedFields: [],
  });
  return { repo, messenger, orders, saga, bookId };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function placeOrder(s: Setup): Promise<Order> {
  await s.orders.setCartItem({
    actor: customer,
    bookId: s.bookId,
    quantity: 2,
  });
  const result = await s.orders.checkout(
    { actor: customer, paymentToken: TOKEN },
    'pedido-1',
  );
  if (!result.ok) throw new Error(result.error.message);
  s.messenger.sent.length = 0;
  return result.data;
}

const statusOf = async (s: Setup, id: string) =>
  (await s.repo.getOrder(id))?.status;

describe('carrito', () => {
  it('suma precio × cantidad y quantity 0 quita el libro', async () => {
    const s = await setup();
    const added = await s.orders.setCartItem({
      actor: customer,
      bookId: s.bookId,
      quantity: 2,
    });
    expect(added).toMatchObject({ ok: true, data: { totalCents: 9_000_000 } });

    const removed = await s.orders.setCartItem({
      actor: customer,
      bookId: s.bookId,
      quantity: 0,
    });
    expect(removed).toMatchObject({
      ok: true,
      data: { items: [], totalCents: 0 },
    });
  });

  it('no acepta libros desconocidos', async () => {
    const s = await setup();
    const result = await s.orders.setCartItem({
      actor: customer,
      bookId: randomUUID(),
      quantity: 1,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });
});

describe('checkout', () => {
  it('crea el pedido PENDING, vacía el carrito, pide la reserva y anuncia order.placed', async () => {
    const s = await setup();
    await s.orders.setCartItem({
      actor: customer,
      bookId: s.bookId,
      quantity: 2,
    });
    const result = await s.orders.checkout(
      { actor: customer, paymentToken: TOKEN },
      'pedido-1',
    );

    expect(result).toMatchObject({
      ok: true,
      data: { status: 'PENDING', totalCents: 9_000_000 },
    });
    expect(await s.repo.getCart(customer.id)).toEqual([]);
    expect(s.messenger.sent).toEqual([
      expect.objectContaining({
        kind: 'command',
        routingKey: 'inventory.reserve',
        payload: expect.objectContaining({
          items: [{ bookId: s.bookId, quantity: 2 }],
        }),
        trace: { correlationId: 'pedido-1' },
      }),
      expect.objectContaining({ kind: 'event', routingKey: 'order.placed' }),
    ]);
  });

  it('el precio queda congelado: si catalog lo cambia después, el pedido no cambia', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    await s.repo.applyBookSnapshot({
      bookId: s.bookId,
      isbn: '9780307474728',
      title: 'Cien años de soledad',
      priceCents: 9_900_000,
      categories: [],
      active: true,
      version: 2,
      changedFields: ['priceCents'],
    });
    expect((await s.repo.getOrder(order.id))?.totalCents).toBe(9_000_000);
  });

  it('con el carrito vacío responde CONFLICT y no envía nada', async () => {
    const s = await setup();
    const result = await s.orders.checkout({
      actor: customer,
      paymentToken: TOKEN,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(s.messenger.sent).toHaveLength(0);
  });
});

describe('ver pedidos', () => {
  it('un cliente no ve pedidos ajenos (responde como si no existieran); el admin sí', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    expect(
      await s.orders.getOrder({ actor: otherCustomer, orderId: order.id }),
    ).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
    expect(
      await s.orders.getOrder({ actor: admin, orderId: order.id }),
    ).toMatchObject({ ok: true });
  });
});

describe('saga de checkout', () => {
  it('camino feliz: reservado → cobro → aprobado → CONFIRMED + inventory.commit', async () => {
    const s = await setup();
    const order = await placeOrder(s);

    await s.saga.onStockReserved(
      { orderId: order.id, expiresAt: '2026-06-01T10:15:00.000Z' },
      meta('m1'),
    );
    expect(await statusOf(s, order.id)).toBe('PAYMENT_PENDING');
    expect(s.messenger.sent[0]).toMatchObject({
      routingKey: 'payment.charge',
      payload: {
        orderId: order.id,
        amountCents: 9_000_000,
        paymentToken: TOKEN,
      },
      // El correlationId del pedido sigue viajando, aunque el evento traiga otro.
      trace: { correlationId: 'pedido-1', causationId: 'm1' },
    });

    await s.saga.onPaymentSucceeded(
      {
        paymentId: randomUUID(),
        orderId: order.id,
        amountCents: 9_000_000,
        currency: 'COP',
      },
      meta('m2'),
    );
    const confirmed = await s.repo.getOrder(order.id);
    expect(confirmed?.status).toBe('CONFIRMED');
    expect(confirmed?.history.map((h) => h.status)).toEqual([
      'PENDING',
      'STOCK_RESERVED',
      'PAYMENT_PENDING',
      'CONFIRMED',
    ]);
    expect(s.messenger.keys()).toEqual([
      'payment.charge',
      'inventory.commit',
      'order.confirmed',
    ]);
    expect(s.repo.orders.get(order.id)?.paymentToken).toBeNull();
  });

  it('sin stock: REJECTED y order.rejected, sin cobrar', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    await s.saga.onStockReservationFailed(
      {
        orderId: order.id,
        unavailable: [{ bookId: s.bookId, requested: 2, available: 0 }],
      },
      meta('m1'),
    );
    expect(await statusOf(s, order.id)).toBe('REJECTED');
    expect(s.messenger.keys()).toEqual(['order.rejected']);
  });

  it('pago rechazado: PAYMENT_FAILED y compensación (inventory.release)', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    await s.saga.onStockReserved(
      { orderId: order.id, expiresAt: '2026-06-01T10:15:00.000Z' },
      meta('m1'),
    );
    await s.saga.onPaymentFailed(
      {
        paymentId: randomUUID(),
        orderId: order.id,
        reason: 'insufficient_funds',
      },
      meta('m2'),
    );
    const failed = await s.repo.getOrder(order.id);
    expect(failed).toMatchObject({
      status: 'PAYMENT_FAILED',
      failureReason: 'Pago rechazado (insufficient_funds)',
    });
    expect(s.messenger.keys()).toEqual([
      'payment.charge',
      'inventory.release',
      'order.payment-failed',
    ]);
  });

  it('si RabbitMQ falla tras cambiar el estado, el reintento vuelve a enviar el comando', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    const event = { orderId: order.id, expiresAt: '2026-06-01T10:15:00.000Z' };

    s.messenger.failNext = true;
    await expect(s.saga.onStockReserved(event, meta('m1'))).rejects.toThrow();
    expect(await statusOf(s, order.id)).toBe('STOCK_RESERVED'); // cambió, pero el cobro no salió

    await s.saga.onStockReserved(event, meta('m1')); // RabbitMQ lo entrega otra vez
    expect(s.messenger.keys()).toEqual(['payment.charge']);
    expect(await statusOf(s, order.id)).toBe('PAYMENT_PENDING');
  });

  it('un stock.reserved repetido después del cobro no vuelve a cobrar', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    const event = { orderId: order.id, expiresAt: '2026-06-01T10:15:00.000Z' };
    await s.saga.onStockReserved(event, meta('m1'));
    expect(await s.saga.onStockReserved(event, meta('m1'))).toBe('ignored');
    expect(s.messenger.keys()).toEqual(['payment.charge']);
  });

  it('un resultado de pago para un pedido ya cerrado se ignora', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    s.repo.force(order.id, 'REJECTED');
    const outcome = await s.saga.onPaymentSucceeded(
      {
        paymentId: randomUUID(),
        orderId: order.id,
        amountCents: 9_000_000,
        currency: 'COP',
      },
      meta('m1'),
    );
    expect(outcome).toBe('ignored');
    expect(s.messenger.sent).toHaveLength(0);
  });

  it('evento de un pedido desconocido → not-found', async () => {
    const s = await setup();
    expect(
      await s.saga.onStockReserved(
        { orderId: randomUUID(), expiresAt: '2026-06-01T10:15:00.000Z' },
        meta('m1'),
      ),
    ).toBe('not-found');
  });
});
