import {
  allocate,
  discountAlone,
  price,
  type PricingLine,
  type PricingPromotion,
} from './pricing.js';

const NO_MIN = 0;
const ALL = { categories: [], bookIds: [] };

const line = (
  bookId: string,
  unitPriceCents: number,
  quantity: number,
  categories: string[] = ['novela'],
): PricingLine => ({ bookId, unitPriceCents, quantity, categories });

const promo = (
  id: string,
  overrides: Partial<PricingPromotion> & Pick<PricingPromotion, 'rule'>,
): PricingPromotion => ({
  id,
  name: `Promo ${id}`,
  code: null,
  scope: ALL,
  minSubtotalCents: 0,
  stackable: false,
  ...overrides,
});

describe('allocate', () => {
  it('reparte en proporción, en enteros, y la suma es exacta', () => {
    const shares = allocate(100, [300, 300, 300]);
    expect(shares.reduce((a, b) => a + b)).toBe(100);
    expect(shares).toEqual([34, 33, 33]);
  });

  it('nunca da a una parte más de su peso, ni más que el total disponible', () => {
    expect(allocate(1_000, [10, 0, 5])).toEqual([10, 0, 5]);
    expect(allocate(0, [10])).toEqual([0]);
    expect(allocate(10, [0, 0])).toEqual([0, 0]);
  });
});

describe('reglas', () => {
  const lines = [line('a', 50_000_00, 1), line('b', 30_000_00, 2)]; // subtotal 110.000

  it('PERCENT: porcentaje del subtotal, redondeado hacia abajo', () => {
    const r = price(
      lines,
      [
        promo('p', {
          rule: { kind: 'PERCENT', percent: 10, maxDiscountCents: null },
        }),
      ],
      NO_MIN,
    );
    expect(r).toMatchObject({
      subtotalCents: 110_000_00,
      discountCents: 11_000_00,
      totalCents: 99_000_00,
    });
  });

  it('PERCENT con tope: no descuenta más que maxDiscountCents', () => {
    const r = price(
      lines,
      [
        promo('p', {
          rule: { kind: 'PERCENT', percent: 50, maxDiscountCents: 20_000_00 },
        }),
      ],
      NO_MIN,
    );
    expect(r.discountCents).toBe(20_000_00);
  });

  it('FIXED_AMOUNT: monto fijo, sin pasar del valor de los libros a los que aplica', () => {
    const fixed = (amountCents: number) =>
      promo('f', {
        rule: { kind: 'FIXED_AMOUNT', amountCents },
        scope: { categories: [], bookIds: ['a'] },
      });
    expect(price(lines, [fixed(5_000_00)], NO_MIN).discountCents).toBe(
      5_000_00,
    );
    expect(price(lines, [fixed(999_000_00)], NO_MIN).discountCents).toBe(
      50_000_00,
    );
  });

  it('BUY_X_PAY_Y: en cada grupo de 3, la unidad más barata sale gratis', () => {
    const cart = [line('caro', 40_000_00, 2), line('barato', 20_000_00, 2)];
    // Unidades: 40, 40, 20 | 20 → un grupo completo, gratis el de 20.
    const r = price(
      cart,
      [promo('x', { rule: { kind: 'BUY_X_PAY_Y', buy: 3, pay: 2 } })],
      NO_MIN,
    );
    expect(r.discountCents).toBe(20_000_00);
  });

  it('BUY_X_PAY_Y 2x1 con 4 unidades iguales: 2 gratis', () => {
    const r = price(
      [line('a', 10_000_00, 4)],
      [promo('x', { rule: { kind: 'BUY_X_PAY_Y', buy: 2, pay: 1 } })],
      NO_MIN,
    );
    expect(r.discountCents).toBe(20_000_00);
  });

  it('el alcance por categoría solo descuenta los libros de esa categoría', () => {
    const cart = [
      line('ficcion', 40_000_00, 1, ['ciencia-ficcion']),
      line('historia', 60_000_00, 1, ['historia']),
    ];
    const r = price(
      cart,
      [
        promo('c', {
          rule: { kind: 'PERCENT', percent: 20, maxDiscountCents: null },
          scope: { categories: ['ciencia-ficcion'], bookIds: [] },
        }),
      ],
      NO_MIN,
    );
    expect(r.discountCents).toBe(8_000_00);
  });

  it('sin el subtotal mínimo, la promoción no aplica', () => {
    const r = price(
      lines,
      [
        promo('m', {
          rule: { kind: 'FIXED_AMOUNT', amountCents: 10_000_00 },
          minSubtotalCents: 200_000_00,
        }),
      ],
      NO_MIN,
    );
    expect(r).toMatchObject({ discountCents: 0, discounts: [] });
  });
});

describe('combinación', () => {
  const lines = [line('a', 100_000_00, 1)];
  const tenPercent = (id: string, stackable: boolean) =>
    promo(id, {
      rule: { kind: 'PERCENT', percent: 10, maxDiscountCents: null },
      stackable,
    });
  const fixed = (id: string, amountCents: number, stackable: boolean) =>
    promo(id, { rule: { kind: 'FIXED_AMOUNT', amountCents }, stackable });

  it('las acumulables se suman, cada una sobre lo que dejó la anterior (porcentaje antes que monto fijo)', () => {
    const r = price(
      lines,
      [fixed('f', 5_000_00, true), tenPercent('p', true)],
      NO_MIN,
    );
    // 10 % de 100.000 = 10.000; luego 5.000 fijos → 15.000.
    expect(r.discounts.map((d) => [d.promotionId, d.amountCents])).toEqual([
      ['p', 10_000_00],
      ['f', 5_000_00],
    ]);
  });

  it('una no acumulable va sola, y gana si da más que todas las acumulables juntas', () => {
    const r = price(
      lines,
      [
        tenPercent('p', true),
        fixed('f', 5_000_00, true),
        fixed('big', 20_000_00, false),
      ],
      NO_MIN,
    );
    expect(r.discounts.map((d) => d.promotionId)).toEqual(['big']);
    expect(r.discountCents).toBe(20_000_00);
  });

  it('si las acumulables juntas dan más, ganan ellas', () => {
    const r = price(
      lines,
      [
        tenPercent('p', true),
        fixed('f', 5_000_00, true),
        fixed('small', 12_000_00, false),
      ],
      NO_MIN,
    );
    expect(r.discountCents).toBe(15_000_00);
  });
});

describe('monto mínimo a pagar', () => {
  it('el descuento se recorta para que el pedido no quede por debajo del mínimo', () => {
    const r = price(
      [line('a', 5_000_00, 1)],
      [promo('f', { rule: { kind: 'FIXED_AMOUNT', amountCents: 10_000_00 } })],
      1_000_00,
    );
    expect(r).toMatchObject({ discountCents: 4_000_00, totalCents: 1_000_00 });
  });

  it('si el pedido ya vale menos que el mínimo, no hay descuento', () => {
    const r = price(
      [line('a', 50_000, 1)],
      [promo('f', { rule: { kind: 'FIXED_AMOUNT', amountCents: 10_000 } })],
      100_000,
    );
    expect(r).toMatchObject({
      discountCents: 0,
      discounts: [],
      totalCents: 50_000,
    });
  });
});

describe('discountAlone', () => {
  it('dice cuánto daría un cupón aunque no sea el mejor', () => {
    const cart = [line('a', 100_000_00, 1)];
    expect(
      discountAlone(
        promo('c', { rule: { kind: 'FIXED_AMOUNT', amountCents: 3_000_00 } }),
        cart,
      ),
    ).toBe(3_000_00);
    expect(
      discountAlone(
        promo('c', {
          rule: { kind: 'FIXED_AMOUNT', amountCents: 3_000_00 },
          minSubtotalCents: 500_000_00,
        }),
        cart,
      ),
    ).toBe(0);
  });
});
