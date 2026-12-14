import { passthroughUnitOfWork } from '@bookstore/common';
import { randomUUID } from 'node:crypto';
import {
  MAX_ADDRESSES,
  ORDER_EVENTS,
  PAYMENT_COMMANDS,
  type Actor,
  type MessageMetadata,
  type Order,
  type ShippingAddress,
} from '@bookstore/contracts';
import { AddressesService } from './addresses.service.js';
import { CheckoutSagaService } from './checkout-saga.service.js';
import { FulfillmentService } from './fulfillment.service.js';
import { OrdersService } from './orders.service.js';
import { normalizeCity, shippingFor, type ShippingRates } from './shipping.js';
import {
  FakePromotions,
  InMemoryOrders,
  RecordingMessenger,
} from './testing/fakes.js';

const customer: Actor = { id: randomUUID(), role: 'CUSTOMER', emailVerified: true };
const otherCustomer: Actor = { id: randomUUID(), role: 'CUSTOMER', emailVerified: true };
const warehouse: Actor = { id: randomUUID(), role: 'WAREHOUSE', emailVerified: true };
const admin: Actor = { id: randomUUID(), role: 'ADMIN', emailVerified: true };

const RATES: ShippingRates = {
  originCity: 'Bogotá',
  localCents: 800_000,
  nationalCents: 1_500_000,
};
const PRICE = 4_500_000;

const address = (city: string): ShippingAddress => ({
  recipientName: 'Ana Lectora',
  phone: '3001234567',
  line1: 'Calle 10 # 20-30',
  line2: null,
  city,
  department: 'Antioquia',
  postalCode: null,
  notes: null,
});

const meta = (messageId: string): MessageMetadata => ({
  messageId,
  correlationId: 'c-1',
  producer: 'payments',
  occurredAt: '2026-06-01T10:00:00.000Z',
  schemaVersion: 1,
});

async function setup() {
  const repo = new InMemoryOrders();
  const messenger = new RecordingMessenger();
  const promotions = new FakePromotions();
  const orders = new OrdersService(
    repo,
    messenger,
    promotions,
    passthroughUnitOfWork,
    RATES,
  );
  const addresses = new AddressesService(repo);
  const fulfillment = new FulfillmentService(
    repo,
    messenger,
    passthroughUnitOfWork,
  );
  const saga = new CheckoutSagaService(repo, messenger, passthroughUnitOfWork);
  const bookId = randomUUID();
  await repo.applyBookSnapshot({
    bookId,
    isbn: '9780307474728',
    title: 'Cien años de soledad',
    priceCents: PRICE,
    categories: [],
    active: true,
    version: 1,
    changedFields: [],
  });
  return {
    repo,
    messenger,
    promotions,
    orders,
    addresses,
    fulfillment,
    saga,
    bookId,
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function saveAddress(s: Setup, actor: Actor, city: string) {
  const saved = await s.addresses.save({
    actor,
    id: null,
    address: address(city),
  });
  if (!saved.ok) throw new Error(saved.error.message);
  return saved.data;
}

async function placeOrder(s: Setup, city = 'Medellín'): Promise<Order> {
  const { id } = await saveAddress(s, customer, city);
  await s.orders.setCartItem({
    actor: customer,
    bookId: s.bookId,
    quantity: 1,
  });
  const placed = await s.orders.checkout({
    actor: customer,
    customerEmail: 'ana@libros.co',
    payment: { token: 'tok_abcdefghijklmnop1234' },
    couponCode: null,
    addressId: id,
  });
  if (!placed.ok) throw new Error(placed.error.message);
  return placed.data;
}

async function paidOrder(s: Setup): Promise<Order> {
  const order = await placeOrder(s);
  await s.saga.onStockReserved(
    { orderId: order.id, expiresAt: '2026-06-01T10:15:00.000Z' },
    meta('reserved'),
  );
  await s.saga.onPaymentSucceeded(
    {
      paymentId: randomUUID(),
      orderId: order.id,
      amountCents: order.totalCents,
      currency: 'COP',
    },
    meta('paid'),
  );
  s.messenger.sent.length = 0;
  return order;
}

const ship = (s: Setup, actor: Actor, orderId: string) =>
  s.fulfillment.fulfill({
    actor,
    orderId,
    action: {
      kind: 'SHIP',
      carrier: 'Servientrega',
      trackingNumber: 'SV-123456',
    },
  });

describe('tarifa de envío', () => {
  it('la ciudad de la bodega es LOCAL aunque se escriba distinto', () => {
    expect(normalizeCity('Bogotá D.C.')).toBe(normalizeCity('BOGOTA'));
    expect(shippingFor({ city: 'bogotá, d.c.' }, RATES)).toEqual({
      zone: 'LOCAL',
      cents: 800_000,
    });
    expect(shippingFor({ city: 'Cali' }, RATES)).toEqual({
      zone: 'NATIONAL',
      cents: 1_500_000,
    });
  });
});

describe('direcciones', () => {
  it('cada cliente ve y edita solo las suyas', async () => {
    const s = await setup();
    const mine = await saveAddress(s, customer, 'Cali');

    expect(await s.addresses.list(otherCustomer)).toEqual({
      ok: true,
      data: [],
    });
    expect(
      await s.addresses.save({
        actor: otherCustomer,
        id: mine.id,
        address: address('Pasto'),
      }),
    ).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(
      await s.addresses.delete({ actor: otherCustomer, id: mine.id }),
    ).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });

    const edited = await s.addresses.save({
      actor: customer,
      id: mine.id,
      address: address('Pasto'),
    });
    expect(edited).toMatchObject({
      ok: true,
      data: { id: mine.id, city: 'Pasto' },
    });
  });

  it(`admite como máximo ${MAX_ADDRESSES}`, async () => {
    const s = await setup();
    for (let i = 0; i < MAX_ADDRESSES; i++)
      await saveAddress(s, customer, 'Cali');
    expect(
      await s.addresses.save({
        actor: customer,
        id: null,
        address: address('Cali'),
      }),
    ).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
  });
});

describe('envío en el carrito y en el pedido', () => {
  it('sin dirección el carrito no suma envío; con dirección sí', async () => {
    const s = await setup();
    const { id } = await saveAddress(s, customer, 'Medellín');
    await s.orders.setCartItem({
      actor: customer,
      bookId: s.bookId,
      quantity: 1,
    });

    expect(
      await s.orders.getCart({
        actor: customer,
        couponCode: null,
        addressId: null,
      }),
    ).toMatchObject({
      ok: true,
      data: { shippingCents: null, totalCents: PRICE },
    });
    expect(
      await s.orders.getCart({
        actor: customer,
        couponCode: null,
        addressId: id,
      }),
    ).toMatchObject({
      ok: true,
      data: { shippingCents: 1_500_000, totalCents: PRICE + 1_500_000 },
    });
  });

  it('sin el email confirmado no se compra (el carrito queda intacto)', async () => {
    const s = await setup();
    const { id } = await saveAddress(s, customer, 'Cali');
    await s.orders.setCartItem({ actor: customer, bookId: s.bookId, quantity: 1 });
    expect(
      await s.orders.checkout({
        actor: { ...customer, emailVerified: false },
        customerEmail: 'ana@libros.co',
        payment: { token: 'tok_abcdefghijklmnop1234' },
        couponCode: null,
        addressId: id,
      }),
    ).toMatchObject({ ok: false, error: { code: 'EMAIL_NOT_VERIFIED' } });
    expect(await s.repo.getCart(customer.id)).toHaveLength(1);
    expect(s.messenger.sent).toEqual([]);
  });

  it('una dirección ajena no sirve ni para cotizar ni para comprar', async () => {
    const s = await setup();
    const theirs = await saveAddress(s, otherCustomer, 'Cali');
    await s.orders.setCartItem({
      actor: customer,
      bookId: s.bookId,
      quantity: 1,
    });
    expect(
      await s.orders.getCart({
        actor: customer,
        couponCode: null,
        addressId: theirs.id,
      }),
    ).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(
      await s.orders.checkout({
        actor: customer,
        customerEmail: 'ana@libros.co',
        payment: { token: 'tok_abcdefghijklmnop1234' },
        couponCode: null,
        addressId: theirs.id,
      }),
    ).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await s.repo.getCart(customer.id)).toHaveLength(1);
  });

  it('el pedido copia la dirección y cobra libros + envío', async () => {
    const s = await setup();
    const order = await placeOrder(s, 'Bogotá');
    expect(order).toMatchObject({
      shippingCents: 800_000,
      shippingZone: 'LOCAL',
      totalCents: PRICE + 800_000,
      shippingAddress: { city: 'Bogotá', recipientName: 'Ana Lectora' },
    });
    expect(s.promotions.requests.at(-1)?.request.shippingCents).toBe(800_000);

    // Editar la dirección después no cambia el pedido.
    const [saved] = await s.repo.listAddresses(customer.id);
    await s.addresses.save({
      actor: customer,
      id: saved.id,
      address: address('Cali'),
    });
    expect((await s.repo.getOrder(order.id))?.shippingAddress?.city).toBe(
      'Bogotá',
    );
  });

  it('con envío gratis de promotions el pedido no cobra el envío', async () => {
    const s = await setup();
    s.promotions.freeShipping = true;
    const order = await placeOrder(s);
    expect(order).toMatchObject({
      shippingCents: 1_500_000,
      shippingDiscountCents: 1_500_000,
      totalCents: PRICE,
    });
  });
});

describe('despacho', () => {
  it('bodega prepara, despacha con guía y marca entregado; cada paso se anuncia', async () => {
    const s = await setup();
    const order = await paidOrder(s);

    expect(
      await s.fulfillment.fulfill({
        actor: warehouse,
        orderId: order.id,
        action: { kind: 'PREPARE' },
      }),
    ).toMatchObject({ ok: true, data: { status: 'PREPARING' } });
    expect(await ship(s, warehouse, order.id)).toMatchObject({
      ok: true,
      data: {
        status: 'SHIPPED',
        shipment: {
          carrier: 'Servientrega',
          trackingNumber: 'SV-123456',
          deliveredAt: null,
        },
      },
    });
    expect(
      await s.fulfillment.fulfill({
        actor: admin,
        orderId: order.id,
        action: { kind: 'DELIVER' },
      }),
    ).toMatchObject({ ok: true, data: { status: 'DELIVERED' } });

    expect(s.messenger.keys()).toEqual([
      ORDER_EVENTS.PREPARING,
      ORDER_EVENTS.SHIPPED,
      ORDER_EVENTS.DELIVERED,
    ]);
    expect(s.messenger.sent[1].payload).toMatchObject({
      shipment: { carrier: 'Servientrega', trackingNumber: 'SV-123456' },
    });
  });

  it('un cliente no despacha, y no se despacha lo que no está pagado', async () => {
    const s = await setup();
    const unpaid = await placeOrder(s);
    expect(await ship(s, customer, unpaid.id)).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    expect(await ship(s, warehouse, unpaid.id)).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' },
    });
  });

  it('repetir un paso responde igual y no lo anuncia dos veces', async () => {
    const s = await setup();
    const order = await paidOrder(s);
    await ship(s, warehouse, order.id);
    expect(await ship(s, warehouse, order.id)).toMatchObject({
      ok: true,
      data: { status: 'SHIPPED' },
    });
    expect(s.messenger.keys()).toEqual([ORDER_EVENTS.SHIPPED]);
  });

  it('bodega ve todos los pedidos y filtra los pendientes por despachar', async () => {
    const s = await setup();
    const order = await paidOrder(s);
    const list = await s.orders.listOrders({
      actor: warehouse,
      page: 1,
      pageSize: 20,
      status: 'CONFIRMED',
    });
    expect(list).toMatchObject({
      ok: true,
      data: { total: 1, items: [{ id: order.id }] },
    });
    expect(
      await s.orders.getOrder({ actor: warehouse, orderId: order.id }),
    ).toMatchObject({
      ok: true,
    });
  });
});

describe('cancelar y pagos repetidos después del pago', () => {
  it('en preparación aún se cancela, con devolución; despachado ya no', async () => {
    const s = await setup();
    const preparing = await paidOrder(s);
    await s.fulfillment.fulfill({
      actor: warehouse,
      orderId: preparing.id,
      action: { kind: 'PREPARE' },
    });
    s.messenger.sent.length = 0;
    expect(
      await s.orders.cancelOrder({ actor: customer, orderId: preparing.id }),
    ).toMatchObject({ ok: true, data: { status: 'CANCELLED' } });
    expect(s.messenger.keys()).toContain(PAYMENT_COMMANDS.REFUND);

    const shipped = await paidOrder(s);
    await ship(s, warehouse, shipped.id);
    expect(
      await s.orders.cancelOrder({ actor: customer, orderId: shipped.id }),
    ).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
  });

  it('bodega no cancela pedidos', async () => {
    const s = await setup();
    const order = await paidOrder(s);
    expect(
      await s.orders.cancelOrder({ actor: warehouse, orderId: order.id }),
    ).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('un payment.succeeded repetido con el pedido ya despachado no devuelve el dinero', async () => {
    const s = await setup();
    const order = await paidOrder(s);
    await ship(s, warehouse, order.id);
    s.messenger.sent.length = 0;
    await s.saga.onPaymentSucceeded(
      {
        paymentId: randomUUID(),
        orderId: order.id,
        amountCents: order.totalCents,
        currency: 'COP',
      },
      meta('paid-again'),
    );
    expect(s.messenger.keys()).not.toContain(PAYMENT_COMMANDS.REFUND);
    expect((await s.repo.getOrder(order.id))?.status).toBe('SHIPPED');
  });
});
