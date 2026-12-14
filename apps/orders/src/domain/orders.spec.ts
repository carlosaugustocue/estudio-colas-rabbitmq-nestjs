import { passthroughUnitOfWork } from '@bookstore/common';
import { randomUUID } from 'node:crypto';
import type { Actor, MessageMetadata, Order } from '@bookstore/contracts';
import { CheckoutSagaService } from './checkout-saga.service.js';
import { OrdersService } from './orders.service.js';
import type { ShippingRates } from './shipping.js';
import {
  FakePromotions,
  InMemoryOrders,
  RecordingMessenger,
} from './testing/fakes.js';

const customer: Actor = { id: randomUUID(), role: 'CUSTOMER', emailVerified: true };
const otherCustomer: Actor = { id: randomUUID(), role: 'CUSTOMER', emailVerified: true };
const admin: Actor = { id: randomUUID(), role: 'ADMIN', emailVerified: true };
const TOKEN = 'tok_abcdefghijklmnop1234';
const EMAIL = 'lectora@libros.co';
/** Cada cliente de prueba tiene guardada una dirección con este id (ver setup). */
const ADDRESS_ID = randomUUID();
const ADDRESS = {
  recipientName: 'Ana Lectora',
  phone: '3001234567',
  line1: 'Calle 10 # 20-30',
  line2: null,
  city: 'Medellín',
  department: 'Antioquia',
  postalCode: null,
  notes: null,
};
const checkoutBy = (actor: Actor) => ({
  actor,
  customerEmail: EMAIL,
  payment: { token: TOKEN },
  couponCode: null,
  addressId: ADDRESS_ID,
});

/** Sin costo de envío: los tests que no son de envíos miran solo libros y descuentos. */
const FREE_RATES: ShippingRates = {
  originCity: 'Bogotá',
  localCents: 0,
  nationalCents: 0,
};

const meta = (messageId: string): MessageMetadata => ({
  messageId,
  correlationId: 'otro-correlation',
  producer: 'inventory',
  occurredAt: '2026-06-01T10:00:00.000Z',
  schemaVersion: 1,
});

async function setup(rates: ShippingRates = FREE_RATES) {
  const repo = new InMemoryOrders();
  const messenger = new RecordingMessenger();
  const promotions = new FakePromotions();
  const orders = new OrdersService(
    repo,
    messenger,
    promotions,
    passthroughUnitOfWork,
    rates,
  );
  const now = new Date().toISOString();
  for (const actor of [customer, otherCustomer, admin]) {
    repo.addresses.set(actor.id, [
      { ...ADDRESS, id: ADDRESS_ID, createdAt: now, updatedAt: now },
    ]);
  }
  const saga = new CheckoutSagaService(repo, messenger, passthroughUnitOfWork);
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
  return { repo, messenger, promotions, orders, saga, bookId };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function placeOrder(s: Setup): Promise<Order> {
  await s.orders.setCartItem({
    actor: customer,
    bookId: s.bookId,
    quantity: 2,
  });
  const result = await s.orders.checkout(checkoutBy(customer), 'pedido-1');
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
    const result = await s.orders.checkout(checkoutBy(customer), 'pedido-1');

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
      expect.objectContaining({
        kind: 'timer',
        routingKey: 'payment-deadline',
        payload: { orderId: result.ok ? result.data.id : '' },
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
    const result = await s.orders.checkout(checkoutBy(customer));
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
        customerEmail: EMAIL,
        paymentMethod: { token: TOKEN },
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
    expect(s.repo.orders.get(order.id)?.paymentMethod).toBeNull();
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

  it('un cobro aprobado para un pedido ya cerrado no lo reabre: se devuelve', async () => {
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
    expect(outcome).toBe('late-payment-refunded');
    expect(await statusOf(s, order.id)).toBe('REJECTED');
    expect(s.messenger.keys()).toEqual(['payment.refund']);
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

async function reserveAndCharge(s: Setup, order: Order) {
  await s.saga.onStockReserved(
    { orderId: order.id, expiresAt: '2026-06-01T10:15:00.000Z' },
    meta('reserved'),
  );
}

async function pay(s: Setup, order: Order) {
  await reserveAndCharge(s, order);
  await s.saga.onPaymentSucceeded(
    {
      paymentId: randomUUID(),
      orderId: order.id,
      amountCents: 9_000_000,
      currency: 'COP',
    },
    meta('paid'),
  );
  s.messenger.sent.length = 0;
}

describe('cobro con el medio de pago del cliente', () => {
  it('el comando de cobro lleva el email y el medio de pago (con aceptaciones de Wompi)', async () => {
    const s = await setup();
    await s.orders.setCartItem({
      actor: customer,
      bookId: s.bookId,
      quantity: 1,
    });
    const payment = {
      token: 'tok_test_1_abcdef',
      acceptanceToken: 'a'.repeat(40),
      personalDataAuthToken: 'p'.repeat(40),
    };
    const placed = await s.orders.checkout({
      actor: customer,
      customerEmail: EMAIL,
      payment,
      couponCode: null,
      addressId: ADDRESS_ID,
    });
    if (!placed.ok) throw new Error('checkout');
    s.messenger.sent.length = 0;
    await reserveAndCharge(s, placed.data);
    expect(s.messenger.sent[0]).toMatchObject({
      routingKey: 'payment.charge',
      payload: { customerEmail: EMAIL, paymentMethod: payment },
    });
  });
});

describe('plazo de pago', () => {
  it('vence sin pago: EXPIRED, se libera el stock y se anuncia order.expired', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    await reserveAndCharge(s, order);
    s.messenger.sent.length = 0;
    expect(
      await s.saga.onPaymentDeadline({ orderId: order.id }, meta('deadline')),
    ).toBe('expired');
    expect(await statusOf(s, order.id)).toBe('EXPIRED');
    expect(s.messenger.keys()).toEqual(['inventory.release', 'order.expired']);
    expect(s.repo.orders.get(order.id)?.paymentMethod).toBeNull();
  });

  it('si ya se pagó, el plazo no hace nada', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    await pay(s, order);
    expect(
      await s.saga.onPaymentDeadline({ orderId: order.id }, meta('deadline')),
    ).toBe('already-settled');
    expect(await statusOf(s, order.id)).toBe('CONFIRMED');
    expect(s.messenger.sent).toHaveLength(0);
  });

  it('un pago aprobado que llega tarde se devuelve (payment.refund)', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    await reserveAndCharge(s, order);
    await s.saga.onPaymentDeadline({ orderId: order.id }, meta('deadline'));
    s.messenger.sent.length = 0;
    const outcome = await s.saga.onPaymentSucceeded(
      {
        paymentId: randomUUID(),
        orderId: order.id,
        amountCents: 9_000_000,
        currency: 'COP',
      },
      meta('late'),
    );
    expect(outcome).toBe('late-payment-refunded');
    expect(s.messenger.sent).toEqual([
      expect.objectContaining({
        routingKey: 'payment.refund',
        payload: expect.objectContaining({ orderId: order.id }),
      }),
    ]);
    expect(await statusOf(s, order.id)).toBe('EXPIRED');
  });

  it('una reserva que llega después de vencer se libera', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    await s.saga.onPaymentDeadline({ orderId: order.id }, meta('deadline'));
    s.messenger.sent.length = 0;
    expect(
      await s.saga.onStockReserved(
        { orderId: order.id, expiresAt: '2026-06-01T10:15:00.000Z' },
        meta('late'),
      ),
    ).toBe('late-reservation-released');
    expect(s.messenger.keys()).toEqual(['inventory.release']);
  });
});

describe('cancelar pedido', () => {
  it('sin pagar: CANCELLED, se libera la reserva y se anuncia', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    await reserveAndCharge(s, order);
    s.messenger.sent.length = 0;
    const result = await s.orders.cancelOrder({
      actor: customer,
      orderId: order.id,
    });
    expect(result).toMatchObject({
      ok: true,
      data: { status: 'CANCELLED', failureReason: 'Cancelado por el cliente' },
    });
    expect(s.messenger.keys()).toEqual([
      'inventory.release',
      'order.cancelled',
    ]);
  });

  it('ya pagado: CANCELLED, devolución del dinero y las unidades vuelven a bodega', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    await pay(s, order);
    await s.orders.cancelOrder({ actor: customer, orderId: order.id });
    expect(await statusOf(s, order.id)).toBe('CANCELLED');
    expect(s.messenger.keys()).toEqual([
      'payment.refund',
      'inventory.restock',
      'order.cancelled',
    ]);
  });

  it('un pedido ajeno no se puede cancelar (y no se revela que existe); el admin sí puede', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    expect(
      await s.orders.cancelOrder({ actor: otherCustomer, orderId: order.id }),
    ).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
    expect(
      await s.orders.cancelOrder({ actor: admin, orderId: order.id }),
    ).toMatchObject({
      ok: true,
      data: { failureReason: 'Cancelado por un administrador' },
    });
  });

  it('cancelar dos veces responde igual y no repite los comandos', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    await s.orders.cancelOrder({ actor: customer, orderId: order.id });
    s.messenger.sent.length = 0;
    expect(
      await s.orders.cancelOrder({ actor: customer, orderId: order.id }),
    ).toMatchObject({ ok: true, data: { status: 'CANCELLED' } });
    expect(s.messenger.sent).toHaveLength(0);
  });

  it('un pedido cerrado de otra forma (rechazado) no se puede cancelar', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    s.repo.force(order.id, 'REJECTED');
    expect(
      await s.orders.cancelOrder({ actor: customer, orderId: order.id }),
    ).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
  });
});

describe('devoluciones', () => {
  it('payment.refunded y payment.refund-failed quedan en el historial una sola vez', async () => {
    const s = await setup();
    const order = await placeOrder(s);
    const refunded = {
      paymentId: randomUUID(),
      orderId: order.id,
      amountCents: 9_000_000,
    };
    expect(await s.saga.onPaymentRefunded(refunded, meta('r1'))).toBe('noted');
    expect(await s.saga.onPaymentRefunded(refunded, meta('r1'))).toBe(
      'duplicate',
    );
    await s.saga.onPaymentRefundFailed(
      {
        paymentId: refunded.paymentId,
        orderId: order.id,
        reason: 'void_rejected',
      },
      meta('r2'),
    );
    const notes = (await s.repo.getOrder(order.id))?.history.map((h) => h.note);
    expect(notes).toEqual([
      'Pedido creado',
      'Dinero devuelto al cliente',
      'La devolución falló (void_rejected): requiere revisión manual',
    ]);
  });
});

describe('descuentos (promotions)', () => {
  const addTwo = (s: Setup) =>
    s.orders.setCartItem({ actor: customer, bookId: s.bookId, quantity: 2 });
  const withCoupon = (couponCode: string) => ({
    ...checkoutBy(customer),
    couponCode,
  });

  it('el carrito muestra subtotal, descuento y total con el cupón', async () => {
    const s = await setup();
    await addTwo(s);
    s.promotions.discountCents = 1_000_000;
    const cart = await s.orders.getCart({
      actor: customer,
      couponCode: 'DIEZ',
      addressId: null,
    });
    expect(cart).toMatchObject({
      ok: true,
      data: {
        subtotalCents: 9_000_000,
        discountCents: 1_000_000,
        totalCents: 8_000_000,
        coupon: { code: 'DIEZ', status: 'APPLIED' },
        pricingAvailable: true,
      },
    });
  });

  it('si promotions no responde, el carrito sale a precio lleno y lo avisa', async () => {
    const s = await setup();
    await addTwo(s);
    s.promotions.next = 'unavailable';
    const cart = await s.orders.getCart({
      actor: customer,
      couponCode: null,
      addressId: null,
    });
    expect(cart).toMatchObject({
      ok: true,
      data: {
        totalCents: 9_000_000,
        discountCents: 0,
        pricingAvailable: false,
      },
    });
  });

  it('el pedido guarda el descuento y cobra el total con descuento', async () => {
    const s = await setup();
    await addTwo(s);
    s.promotions.discountCents = 1_000_000;
    const placed = await s.orders.checkout(withCoupon('DIEZ'));
    expect(placed).toMatchObject({
      ok: true,
      data: {
        subtotalCents: 9_000_000,
        discountCents: 1_000_000,
        totalCents: 8_000_000,
        couponCode: 'DIEZ',
      },
    });
    if (!placed.ok) throw new Error('checkout');
    // promotions apartó los usos con el mismo id con que se creó el pedido.
    expect(s.promotions.requests.at(-1)).toMatchObject({
      kind: 'reserve',
      request: { orderId: placed.data.id, couponCode: 'DIEZ' },
    });
    s.messenger.sent.length = 0;
    await s.saga.onStockReserved(
      { orderId: placed.data.id, expiresAt: '2026-06-01T10:15:00.000Z' },
      meta('reserved'),
    );
    expect(s.messenger.sent[0]).toMatchObject({
      routingKey: 'payment.charge',
      payload: { amountCents: 8_000_000 },
    });
  });

  it('sin respuesta de promotions no se vende: UNAVAILABLE, sin pedido y el carrito intacto', async () => {
    const s = await setup();
    await addTwo(s);
    s.promotions.next = 'unavailable';
    expect(await s.orders.checkout(checkoutBy(customer))).toMatchObject({
      ok: false,
      error: { code: 'UNAVAILABLE' },
    });
    expect(s.repo.orders.size).toBe(0);
    expect(await s.repo.getCart(customer.id)).toHaveLength(1);
    expect(s.messenger.sent).toHaveLength(0);
  });

  it('un cupón rechazado detiene la compra con el mensaje de promotions', async () => {
    const s = await setup();
    await addTwo(s);
    s.promotions.next = 'rejected';
    s.promotions.rejectMessage = 'El cupón ya no tiene usos disponibles';
    expect(await s.orders.checkout(withCoupon('AGOTADO'))).toMatchObject({
      ok: false,
      error: {
        code: 'CONFLICT',
        message: 'El cupón ya no tiene usos disponibles',
      },
    });
    expect(s.repo.orders.size).toBe(0);
  });

  it('si el carrito cambia mientras se calculaba, no se crea el pedido y los usos se devuelven', async () => {
    const s = await setup();
    await addTwo(s);
    s.promotions.discountCents = 1_000_000;
    s.promotions.afterReserve = () => {
      void s.repo.setCartItem(customer.id, s.bookId, 3, 20);
    };
    const result = await s.orders.checkout(withCoupon('DIEZ'));
    expect(result).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(s.repo.orders.size).toBe(0);
    expect(s.messenger.sent).toEqual([
      expect.objectContaining({
        kind: 'command',
        routingKey: 'promotions.release',
      }),
    ]);
  });
});
