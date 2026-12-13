import { randomUUID } from 'node:crypto';
import {
  promotionDefinitionSchema,
  type Actor,
  type PromotionDefinition,
} from '@bookstore/contracts';
import { PricingService } from './pricing.service.js';
import { PromotionsAdminService } from './promotions-admin.service.js';
import { InMemoryPromotions } from './testing/fakes.js';

const admin: Actor = { id: randomUUID(), role: 'ADMIN' };
const customer: Actor = { id: randomUUID(), role: 'CUSTOMER' };
const BOOK = randomUUID();
const SCIFI = randomUUID();

/** Pasa por el esquema para tener los valores por defecto, como llega por RPC. */
const definition = (input: Record<string, unknown>): PromotionDefinition =>
  promotionDefinitionSchema.parse({
    startsAt: '2026-01-01T00:00:00.000Z',
    endsAt: '2026-12-31T23:59:59.000Z',
    ...input,
  });

function setup() {
  const repo = new InMemoryPromotions();
  repo.books.set(BOOK, { categories: ['novela'], version: 1 });
  repo.books.set(SCIFI, { categories: ['ciencia-ficcion'], version: 1 });
  const pricing = new PricingService(repo, () => repo.now);
  const admins = new PromotionsAdminService(repo);
  const create = async (input: Record<string, unknown>) => {
    const r = await admins.create({
      actor: admin,
      definition: definition(input),
    });
    if (!r.ok) throw new Error(r.error.message);
    return r.data;
  };
  return { repo, pricing, admins, create };
}

/** 2 novelas de 50.000 + 1 de ciencia ficción de 40.000 = 140.000. */
const cart = (
  couponCode: string | null = null,
  shippingCents: number | null = null,
) => ({
  customerId: customer.id,
  couponCode,
  lines: [
    { bookId: BOOK, unitPriceCents: 50_000_00, quantity: 2 },
    { bookId: SCIFI, unitPriceCents: 40_000_00, quantity: 1 },
  ],
  shippingCents,
});

describe('administración', () => {
  it('solo un ADMIN crea promociones', async () => {
    const s = setup();
    const r = await s.admins.create({
      actor: customer,
      definition: definition({
        name: 'Truco',
        rule: { kind: 'PERCENT', percent: 90 },
      }),
    });
    expect(r).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('no permite dos promociones con el mismo código', async () => {
    const s = setup();
    await s.create({
      name: 'Bienvenida',
      code: 'BIENVENIDO10',
      rule: { kind: 'PERCENT', percent: 10 },
    });
    const r = await s.admins.create({
      actor: admin,
      definition: definition({
        name: 'Otra',
        code: 'bienvenido10',
        rule: { kind: 'PERCENT', percent: 5 },
      }),
    });
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
  });

  it('editar con una versión vieja responde CONFLICT (no pisa el cambio de otro admin)', async () => {
    const s = setup();
    const p = await s.create({
      name: 'Original',
      rule: { kind: 'PERCENT', percent: 10 },
    });
    const edit = (version: number) =>
      s.admins.update({
        actor: admin,
        id: p.id,
        version,
        definition: definition({
          name: 'Editada',
          rule: { kind: 'PERCENT', percent: 15 },
        }),
      });
    expect(await edit(1)).toMatchObject({
      ok: true,
      data: { name: 'Editada', version: 2 },
    });
    expect(await edit(1)).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' },
    });
  });

  it('el esquema rechaza fechas al revés y un "lleva 2 paga 2"', () => {
    expect(() =>
      definition({
        name: 'Al revés',
        rule: { kind: 'PERCENT', percent: 10 },
        startsAt: '2026-12-31T00:00:00.000Z',
        endsAt: '2026-01-01T00:00:00.000Z',
      }),
    ).toThrow();
    expect(() =>
      definition({
        name: '2x2',
        rule: { kind: 'BUY_X_PAY_Y', buy: 2, pay: 2 },
      }),
    ).toThrow();
  });
});

describe('cotizar un carrito', () => {
  it('aplica sola una promoción automática vigente', async () => {
    const s = setup();
    await s.create({
      name: '20 % en ciencia ficción',
      rule: { kind: 'PERCENT', percent: 20 },
      scope: { categories: ['ciencia-ficcion'] },
    });
    const r = await s.pricing.quote(cart());
    expect(r).toMatchObject({
      ok: true,
      data: {
        subtotalCents: 140_000_00,
        discountCents: 8_000_00,
        totalCents: 132_000_00,
        coupon: null,
      },
    });
  });

  it('ignora las promociones desactivadas o fuera de fecha', async () => {
    const s = setup();
    const p = await s.create({
      name: 'Apagada',
      rule: { kind: 'PERCENT', percent: 10 },
    });
    await s.admins.setActive({ actor: admin, id: p.id, active: false });
    await s.create({
      name: 'Futura',
      rule: { kind: 'PERCENT', percent: 10 },
      startsAt: '2026-07-01T00:00:00.000Z',
      endsAt: '2026-08-01T00:00:00.000Z',
    });
    expect(await s.pricing.quote(cart())).toMatchObject({
      ok: true,
      data: { discountCents: 0 },
    });
  });

  it('cupón válido → APPLIED; inexistente → NOT_FOUND; no cumple el mínimo → NOT_ELIGIBLE', async () => {
    const s = setup();
    await s.create({
      name: 'Diez mil',
      code: 'DIEZMIL',
      rule: { kind: 'FIXED_AMOUNT', amountCents: 10_000_00 },
    });
    await s.create({
      name: 'Grandes compras',
      code: 'GRANDE',
      rule: { kind: 'PERCENT', percent: 10 },
      minSubtotalCents: 500_000_00,
    });
    expect(await s.pricing.quote(cart('DIEZMIL'))).toMatchObject({
      ok: true,
      data: { discountCents: 10_000_00, coupon: { status: 'APPLIED' } },
    });
    expect(await s.pricing.quote(cart('NOEXISTE'))).toMatchObject({
      ok: true,
      data: {
        discountCents: 0,
        coupon: { status: 'NOT_FOUND', message: 'El cupón no existe' },
      },
    });
    expect(await s.pricing.quote(cart('GRANDE'))).toMatchObject({
      ok: true,
      data: { coupon: { status: 'NOT_ELIGIBLE' } },
    });
  });

  it('si una automática no acumulable da más que el cupón, gana ella y el cupón queda NOT_BEST', async () => {
    const s = setup();
    await s.create({
      name: 'Cuarto de precio',
      rule: { kind: 'PERCENT', percent: 25 },
    });
    await s.create({
      name: 'Poquito',
      code: 'POQUITO',
      rule: { kind: 'FIXED_AMOUNT', amountCents: 1_000_00 },
    });
    const r = await s.pricing.quote(cart('POQUITO'));
    expect(r).toMatchObject({
      ok: true,
      data: { discountCents: 35_000_00, coupon: { status: 'NOT_BEST' } },
    });
  });

  it('un cliente no puede usar dos veces un cupón de un uso por cliente', async () => {
    const s = setup();
    await s.create({
      name: 'Bienvenida',
      code: 'BIENVENIDO10',
      rule: { kind: 'PERCENT', percent: 10 },
      maxUsesPerCustomer: 1,
    });
    const first = await s.pricing.reserve({
      ...cart('BIENVENIDO10'),
      orderId: randomUUID(),
    });
    expect(first).toMatchObject({
      ok: true,
      data: { discountCents: 14_000_00 },
    });
    expect(await s.pricing.quote(cart('BIENVENIDO10'))).toMatchObject({
      ok: true,
      data: { coupon: { status: 'EXHAUSTED' } },
    });
  });
});

describe('apartar usos al hacer el pedido', () => {
  it('un cupón inválido detiene el pedido con CONFLICT y su mensaje', async () => {
    const s = setup();
    const r = await s.pricing.reserve({
      ...cart('NOEXISTE'),
      orderId: randomUUID(),
    });
    expect(r).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: 'El cupón no existe' },
    });
  });

  it('repetir la petición del mismo pedido no aparta otro uso', async () => {
    const s = setup();
    await s.create({
      name: 'Diez mil',
      code: 'DIEZMIL',
      rule: { kind: 'FIXED_AMOUNT', amountCents: 10_000_00 },
    });
    const orderId = randomUUID();
    await s.pricing.reserve({ ...cart('DIEZMIL'), orderId });
    expect(
      await s.pricing.reserve({ ...cart('DIEZMIL'), orderId }),
    ).toMatchObject({
      ok: true,
      data: { discountCents: 10_000_00 },
    });
    expect(s.repo.statusOf(orderId)).toEqual(['RESERVED']);
  });

  it('si otro pedido se lleva el último uso de una automática, se recalcula sin ella', async () => {
    const s = setup();
    const p = await s.create({
      name: 'Solo 1',
      rule: { kind: 'PERCENT', percent: 10 },
      maxUses: 1,
    });
    s.repo.stealNextReserve = [p.id];
    const r = await s.pricing.reserve({ ...cart(), orderId: randomUUID() });
    expect(r).toMatchObject({
      ok: true,
      data: { discountCents: 0, discounts: [] },
    });
  });

  it('si se lleva el último uso del cupón, el pedido se detiene (el cliente decide)', async () => {
    const s = setup();
    const p = await s.create({
      name: 'Último',
      code: 'ULTIMO',
      rule: { kind: 'PERCENT', percent: 10 },
      maxUses: 1,
    });
    s.repo.stealNextReserve = [p.id];
    const r = await s.pricing.reserve({
      ...cart('ULTIMO'),
      orderId: randomUUID(),
    });
    expect(r).toMatchObject({
      ok: false,
      error: { message: 'El cupón ya no tiene usos disponibles' },
    });
  });
});

describe('ciclo de vida de un uso (eventos order.*)', () => {
  async function reserved() {
    const s = setup();
    await s.create({
      name: 'Diez mil',
      code: 'DIEZMIL',
      rule: { kind: 'FIXED_AMOUNT', amountCents: 10_000_00 },
      maxUses: 1,
    });
    const orderId = randomUUID();
    await s.pricing.reserve({ ...cart('DIEZMIL'), orderId });
    return { ...s, orderId };
  }

  it('order.confirmed → CONSUMED', async () => {
    const s = await reserved();
    expect(await s.pricing.consume(s.orderId)).toBe('consumed');
    expect(s.repo.statusOf(s.orderId)).toEqual(['CONSUMED']);
  });

  it('pedido fallido → RELEASED, y el uso vuelve a estar disponible para otro', async () => {
    const s = await reserved();
    expect(await s.pricing.release(s.orderId, false)).toBe('released');
    expect(await s.pricing.quote(cart('DIEZMIL'))).toMatchObject({
      ok: true,
      data: { coupon: { status: 'APPLIED' } },
    });
  });

  it('un pedido pagado y cancelado devuelve también el uso consumido', async () => {
    const s = await reserved();
    await s.pricing.consume(s.orderId);
    expect(await s.pricing.release(s.orderId, false)).toBe('nothing-reserved');
    expect(await s.pricing.release(s.orderId, true)).toBe('released');
  });

  it('repetir el evento no cambia nada (idempotente)', async () => {
    const s = await reserved();
    await s.pricing.consume(s.orderId);
    expect(await s.pricing.consume(s.orderId)).toBe('nothing-reserved');
    expect(s.repo.statusOf(s.orderId)).toEqual(['CONSUMED']);
  });

  it('un order.confirmed repetido después de cancelar no vuelve a consumir el uso devuelto', async () => {
    const s = await reserved();
    await s.pricing.consume(s.orderId);
    await s.pricing.release(s.orderId, true);
    expect(await s.pricing.consume(s.orderId)).toBe('nothing-reserved');
    expect(s.repo.statusOf(s.orderId)).toEqual(['RELEASED']);
  });

  it('el job libera los usos de pedidos que nunca se crearon', async () => {
    const s = await reserved();
    expect(
      await s.pricing.releaseStale(new Date(s.repo.now.getTime() + 1)),
    ).toBe(1);
    expect(s.repo.statusOf(s.orderId)).toEqual(['RELEASED']);
  });
});

describe('envío gratis', () => {
  const SHIPPING = 15_000_00;

  it('una automática "desde X" descuenta el envío y se suma a las de libros', async () => {
    const s = setup();
    await s.create({
      name: 'Envío gratis desde 100.000',
      rule: { kind: 'FREE_SHIPPING' },
      minSubtotalCents: 100_000_00,
    });
    await s.create({ name: '10 % en todo', rule: { kind: 'PERCENT', percent: 10 } });

    const r = await s.pricing.quote(cart(null, SHIPPING));
    expect(r).toMatchObject({
      ok: true,
      data: {
        subtotalCents: 140_000_00,
        discountCents: 14_000_00,
        shippingCents: SHIPPING,
        shippingDiscountCents: SHIPPING,
        shippingDiscount: { appliesTo: 'SHIPPING', amountCents: SHIPPING },
        totalCents: 126_000_00,
      },
    });
  });

  it('por debajo del mínimo se cobra el envío', async () => {
    const s = setup();
    await s.create({
      name: 'Envío gratis desde 500.000',
      rule: { kind: 'FREE_SHIPPING' },
      minSubtotalCents: 500_000_00,
    });
    expect(await s.pricing.quote(cart(null, SHIPPING))).toMatchObject({
      ok: true,
      data: {
        shippingDiscount: null,
        totalCents: 140_000_00 + SHIPPING,
      },
    });
  });

  it('un cupón de envío gratis: sin dirección pide elegirla; con dirección se aplica y se aparta', async () => {
    const s = setup();
    await s.create({
      name: 'Envío gratis con cupón',
      code: 'ENVIOGRATIS',
      rule: { kind: 'FREE_SHIPPING' },
      maxUses: 1,
    });
    expect(await s.pricing.quote(cart('ENVIOGRATIS'))).toMatchObject({
      ok: true,
      data: {
        coupon: {
          status: 'NOT_ELIGIBLE',
          message: 'Elige una dirección de envío para aplicar el envío gratis',
        },
      },
    });

    const orderId = randomUUID();
    const reserved = await s.pricing.reserve({
      ...cart('ENVIOGRATIS', SHIPPING),
      orderId,
    });
    expect(reserved).toMatchObject({
      ok: true,
      data: { coupon: { status: 'APPLIED' }, shippingDiscountCents: SHIPPING },
    });
    // Su único uso quedó apartado: otro pedido ya no lo consigue.
    expect(
      await s.pricing.quote(cart('ENVIOGRATIS', SHIPPING)),
    ).toMatchObject({ ok: true, data: { coupon: { status: 'EXHAUSTED' } } });

  });

  it('si ya hay envío gratis automático, el cupón de envío no se gasta', async () => {
    const s = setup();
    await s.create({ name: 'Envío gratis siempre', rule: { kind: 'FREE_SHIPPING' } });
    await s.create({
      name: 'Cupón de envío',
      code: 'ENVIOGRATIS',
      rule: { kind: 'FREE_SHIPPING' },
    });
    expect(await s.pricing.quote(cart('ENVIOGRATIS', SHIPPING))).toMatchObject({
      ok: true,
      data: {
        coupon: { status: 'NOT_BEST', message: 'El envío ya es gratis con otra promoción' },
        shippingDiscount: { code: null },
      },
    });
  });
});
