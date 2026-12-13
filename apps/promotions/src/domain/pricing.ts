import type {
  AppliedDiscount,
  PromotionRule,
  PromotionScope,
} from '@bookstore/contracts';

/** Una línea del pedido con las categorías del libro (de la copia local del catálogo). */
export interface PricingLine {
  bookId: string;
  categories: readonly string[];
  unitPriceCents: number;
  quantity: number;
}

/** Lo que el motor necesita de una promoción (ya filtrada por vigencia y usos). */
export interface PricingPromotion {
  id: string;
  name: string;
  code: string | null;
  rule: PromotionRule;
  scope: PromotionScope;
  minSubtotalCents: number;
  stackable: boolean;
}

export interface PricingResult {
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  discounts: AppliedDiscount[];
}

type ItemRuleKind = Exclude<PromotionRule['kind'], 'FREE_SHIPPING'>;

/** Las promociones por unidad van antes que las de porcentaje y estas antes que las de monto fijo. */
const STACK_ORDER: Record<ItemRuleKind, number> = {
  BUY_X_PAY_Y: 0,
  PERCENT: 1,
  FIXED_AMOUNT: 2,
};

/** ¿Descuenta el envío y no los libros? */
export const isFreeShipping = (p: PricingPromotion): boolean =>
  p.rule.kind === 'FREE_SHIPPING';

const sum = (values: readonly number[]): number =>
  values.reduce((total, v) => total + v, 0);

export const subtotalOf = (lines: readonly PricingLine[]): number =>
  sum(lines.map((l) => l.unitPriceCents * l.quantity));

/**
 * Reparte `total` en proporción a `weights` sin pasarse de ninguno, en
 * centavos enteros: lo que sobra al redondear va a las partes con mayor
 * fracción. La suma devuelta es min(total, suma de weights).
 */
export function allocate(total: number, weights: readonly number[]): number[] {
  const available = sum(weights);
  if (available <= 0 || total <= 0) {
    return weights.map(() => 0);
  }
  const target = Math.min(total, available);
  const ratio = target / available;
  const shares = weights.map((w) => Math.min(w, Math.floor(w * ratio)));
  let rest = target - sum(shares);
  const byFraction = weights
    .map((w, i) => ({ i, fraction: w * ratio - Math.floor(w * ratio) }))
    .sort((a, b) => b.fraction - a.fraction || a.i - b.i);
  // Una o dos pasadas bastan: rest es menor que el número de partes con margen.
  while (rest > 0) {
    let moved = false;
    for (const { i } of byFraction) {
      if (rest === 0) break;
      if (shares[i] < weights[i]) {
        shares[i] += 1;
        rest -= 1;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return shares;
}

const appliesTo = (scope: PromotionScope, line: PricingLine): boolean => {
  if (scope.categories.length === 0 && scope.bookIds.length === 0) {
    return true;
  }
  return (
    scope.bookIds.includes(line.bookId) ||
    line.categories.some((c) => scope.categories.includes(c))
  );
};

/**
 * Descuento de una promoción sobre lo que queda por pagar de cada línea
 * (`remaining`, en el mismo orden que `lines`). Devuelve cuánto descuenta en
 * cada línea; nunca más de lo que queda en ella.
 */
export function discountPerLine(
  promotion: PricingPromotion,
  lines: readonly PricingLine[],
  remaining: readonly number[],
): number[] {
  const eligible = lines.map((l) => appliesTo(promotion.scope, l));
  const eligibleRemaining = remaining.map((r, i) => (eligible[i] ? r : 0));
  const rule = promotion.rule;

  switch (rule.kind) {
    case 'PERCENT': {
      const raw = Math.floor((sum(eligibleRemaining) * rule.percent) / 100);
      const total =
        rule.maxDiscountCents === null
          ? raw
          : Math.min(raw, rule.maxDiscountCents);
      return allocate(total, eligibleRemaining);
    }
    case 'FIXED_AMOUNT':
      return allocate(rule.amountCents, eligibleRemaining);
    case 'BUY_X_PAY_Y': {
      // Todas las unidades que aplican, de la más cara a la más barata. En
      // cada grupo de `buy`, las (buy - pay) últimas (las más baratas) son gratis.
      const units = lines
        .flatMap((l, i) =>
          eligible[i]
            ? Array.from({ length: l.quantity }, () => ({
                line: i,
                price: l.unitPriceCents,
              }))
            : [],
        )
        .sort((a, b) => b.price - a.price || a.line - b.line);
      const free = lines.map(() => 0);
      const groups = Math.floor(units.length / rule.buy);
      for (let g = 0; g < groups; g++) {
        const group = units.slice(g * rule.buy, (g + 1) * rule.buy);
        for (const unit of group.slice(rule.pay)) {
          free[unit.line] += unit.price;
        }
      }
      return free.map((amount, i) => Math.min(amount, eligibleRemaining[i]));
    }
    case 'FREE_SHIPPING':
      // Descuenta el envío, no los libros (ver freeShipping).
      return lines.map(() => 0);
  }
}

interface Option {
  discounts: AppliedDiscount[];
  total: number;
}

/** Aplica las promociones una tras otra, cada una sobre lo que dejó la anterior. */
function applyInSequence(
  promotions: readonly PricingPromotion[],
  lines: readonly PricingLine[],
): Option {
  let remaining = lines.map((l) => l.unitPriceCents * l.quantity);
  const discounts: AppliedDiscount[] = [];
  for (const promotion of promotions) {
    const perLine = discountPerLine(promotion, lines, remaining);
    const amount = sum(perLine);
    if (amount <= 0) continue;
    remaining = remaining.map((r, i) => r - perLine[i]);
    discounts.push({
      promotionId: promotion.id,
      name: promotion.name,
      code: promotion.code,
      amountCents: amount,
    });
  }
  return { discounts, total: sum(discounts.map((d) => d.amountCents)) };
}

/** ¿Cumple el pedido el monto mínimo de la promoción? */
const meetsMinimum = (p: PricingPromotion, subtotal: number): boolean =>
  subtotal >= p.minSubtotalCents;

/** Cuánto descontaría la promoción si fuera la única (para explicar un cupón). */
export function discountAlone(
  promotion: PricingPromotion,
  lines: readonly PricingLine[],
): number {
  if (!meetsMinimum(promotion, subtotalOf(lines))) {
    return 0;
  }
  return applyInSequence([promotion], lines).total;
}

/**
 * Elige la mejor combinación para el cliente:
 * - cada promoción no acumulable, sola;
 * - todas las acumulables juntas (por unidad → porcentaje → monto fijo).
 * Gana la que más descuenta. El descuento se recorta para que el pedido no
 * baje de `minPayableCents`.
 */
export function price(
  lines: readonly PricingLine[],
  promotions: readonly PricingPromotion[],
  minPayableCents: number,
): PricingResult {
  const subtotal = subtotalOf(lines);
  const candidates = promotions
    .filter((p) => !isFreeShipping(p) && meetsMinimum(p, subtotal))
    .sort((a, b) => a.id.localeCompare(b.id));

  const stackOrder = (p: PricingPromotion): number =>
    STACK_ORDER[p.rule.kind as ItemRuleKind];
  const stackable = candidates
    .filter((p) => p.stackable)
    .sort((a, b) => stackOrder(a) - stackOrder(b));
  const options: Option[] = [
    ...candidates
      .filter((p) => !p.stackable)
      .map((p) => applyInSequence([p], lines)),
    applyInSequence(stackable, lines),
  ];
  const best = options.reduce((a, b) => (b.total > a.total ? b : a));

  const cap = Math.max(0, subtotal - minPayableCents);
  const discounts = capDiscounts(best.discounts, cap);
  const discount = sum(discounts.map((d) => d.amountCents));
  return {
    subtotalCents: subtotal,
    discountCents: discount,
    totalCents: subtotal - discount,
    discounts,
  };
}

/** Recorta desde la última promoción aplicada hasta que la suma quepa en `cap`. */
function capDiscounts(
  discounts: readonly AppliedDiscount[],
  cap: number,
): AppliedDiscount[] {
  let excess = sum(discounts.map((d) => d.amountCents)) - cap;
  if (excess <= 0) {
    return [...discounts];
  }
  const capped = [...discounts];
  for (let i = capped.length - 1; i >= 0 && excess > 0; i--) {
    const cut = Math.min(excess, capped[i].amountCents);
    capped[i] = { ...capped[i], amountCents: capped[i].amountCents - cut };
    excess -= cut;
  }
  return capped.filter((d) => d.amountCents > 0);
}

/** ¿Podría la promoción de envío gratis aplicar a este carrito (monto mínimo y libros)? */
export const freeShippingEligible = (
  promotion: PricingPromotion,
  lines: readonly PricingLine[],
): boolean =>
  isFreeShipping(promotion) &&
  meetsMinimum(promotion, subtotalOf(lines)) &&
  lines.some((l) => appliesTo(promotion.scope, l));

/**
 * Elige la promoción de envío gratis: primero las automáticas (no gastan el
 * cupón del cliente), luego por id para que el resultado sea estable. Sin
 * costo de envío conocido (null) o envío en 0, no hay nada que descontar.
 */
export function freeShipping(
  promotions: readonly PricingPromotion[],
  lines: readonly PricingLine[],
  shippingCents: number | null,
): AppliedDiscount | null {
  if (shippingCents === null || shippingCents <= 0) {
    return null;
  }
  const [chosen] = promotions
    .filter((p) => freeShippingEligible(p, lines))
    .sort(
      (a, b) =>
        Number(a.code !== null) - Number(b.code !== null) ||
        a.id.localeCompare(b.id),
    );
  return chosen
    ? {
        promotionId: chosen.id,
        name: chosen.name,
        code: chosen.code,
        amountCents: shippingCents,
        appliesTo: 'SHIPPING',
      }
    : null;
}
