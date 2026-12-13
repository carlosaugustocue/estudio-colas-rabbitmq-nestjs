import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  MIN_PAYABLE_CENTS,
  rpcFail,
  rpcOk,
  type AppliedDiscount,
  type CouponResult,
  type CouponStatus,
  type Quote,
  type QuoteRequest,
  type ReservePromotionsRequest,
  type RpcResult,
} from '@bookstore/contracts';
import {
  discountAlone,
  freeShipping,
  freeShippingEligible,
  isFreeShipping,
  price,
  type PricingLine,
} from './pricing.js';
import {
  PROMOTIONS_PORTS,
  type PromotionRecord,
  type PromotionsRepository,
  type RedemptionStatus,
  type Usage,
  type UseToReserve,
} from './ports.js';

const COUPON_MESSAGES: Record<CouponStatus, string> = {
  APPLIED: 'Cupón aplicado',
  NOT_BEST: 'Ya tienes una promoción mejor que no se acumula con este cupón',
  NOT_FOUND: 'El cupón no existe',
  INACTIVE: 'El cupón no está vigente',
  EXHAUSTED: 'El cupón ya no tiene usos disponibles',
  NOT_ELIGIBLE: 'Tu carrito no cumple las condiciones del cupón',
};

/** Estados del cupón con los que el pedido puede seguir. */
const USABLE_COUPON: readonly CouponStatus[] = ['APPLIED', 'NOT_BEST'];

/** Si otro pedido se lleva el último uso, se recalcula sin esa promoción (pocas veces). */
const MAX_RESERVE_ATTEMPTS = 3;

const couponResult = (
  code: string,
  status: CouponStatus,
  message: string = COUPON_MESSAGES[status],
): CouponResult => ({ code, status, message });

interface CouponVerdict {
  status: CouponStatus;
  message?: string;
}

const sumOf = (discounts: readonly AppliedDiscount[]): number =>
  discounts.reduce((s, d) => s + d.amountCents, 0);

/** Arma la cotización: los libros con sus descuentos y, aparte, el envío con el suyo. */
export const buildQuote = (
  subtotalCents: number,
  itemDiscounts: readonly AppliedDiscount[],
  shippingCents: number | null,
  shippingDiscount: AppliedDiscount | null,
  coupon: CouponResult | null,
): Quote => {
  const discountCents = sumOf(itemDiscounts);
  const shippingDiscountCents = shippingDiscount?.amountCents ?? 0;
  return {
    subtotalCents,
    discountCents,
    shippingCents,
    shippingDiscountCents,
    shippingDiscount,
    totalCents:
      subtotalCents - discountCents + (shippingCents ?? 0) - shippingDiscountCents,
    discounts: [...itemDiscounts],
    coupon,
  };
};

export const isLive = (p: PromotionRecord, now: Date): boolean =>
  p.active &&
  Date.parse(p.startsAt) <= now.getTime() &&
  now.getTime() < Date.parse(p.endsAt);

const withinLimits = (
  p: PromotionRecord,
  usage: Usage | undefined,
): boolean => {
  const used = usage ?? { total: 0, byCustomer: 0 };
  return (
    (p.maxUses === null || used.total < p.maxUses) &&
    (p.maxUsesPerCustomer === null || used.byCustomer < p.maxUsesPerCustomer)
  );
};

interface Evaluation {
  quote: Quote;
  uses: UseToReserve[];
}

/**
 * Calcula descuentos (quote) y aparta los usos de cada promoción para un
 * pedido (reserve). Los usos se confirman o devuelven al escuchar los eventos
 * order.* (coreografía: orders no le ordena nada a promotions).
 */
@Injectable()
export class PricingService {
  private readonly logger = new Logger(PricingService.name);

  constructor(
    @Inject(PROMOTIONS_PORTS.REPOSITORY)
    private readonly repository: PromotionsRepository,
    @Inject(PROMOTIONS_PORTS.CLOCK) private readonly clock: () => Date,
  ) {}

  async quote(req: QuoteRequest): Promise<RpcResult<Quote>> {
    return rpcOk((await this.evaluate(req, new Set())).quote);
  }

  async reserve(req: ReservePromotionsRequest): Promise<RpcResult<Quote>> {
    const excluded = new Set<string>();
    for (let attempt = 0; attempt < MAX_RESERVE_ATTEMPTS; attempt++) {
      const { quote, uses } = await this.evaluate(req, excluded);
      if (quote.coupon && !USABLE_COUPON.includes(quote.coupon.status)) {
        return rpcFail('CONFLICT', quote.coupon.message);
      }
      if (uses.length === 0) {
        return rpcOk(quote);
      }
      const outcome = await this.repository.reserveUses(
        req.orderId,
        req.customerId,
        uses,
      );
      switch (outcome.kind) {
        case 'reserved':
          return rpcOk(quote);
        case 'duplicate': {
          // La petición se repitió: se responde con lo que ya se apartó.
          const shipping =
            outcome.discounts.find((d) => d.appliesTo === 'SHIPPING') ?? null;
          return rpcOk(
            buildQuote(
              quote.subtotalCents,
              outcome.discounts.filter((d) => d.appliesTo !== 'SHIPPING'),
              quote.shippingCents,
              shipping,
              quote.coupon,
            ),
          );
        }
        case 'limit-reached':
          this.logger.warn({
            msg: 'Usos agotados mientras se apartaban; se recalcula',
            orderId: req.orderId,
            promotionIds: outcome.promotionIds,
          });
          outcome.promotionIds.forEach((id) => excluded.add(id));
      }
    }
    return rpcFail(
      'CONFLICT',
      'Las promociones cambiaron mientras comprabas; revisa el carrito',
    );
  }

  /**
   * order.confirmed: el uso apartado pasa a consumido. Solo desde RESERVED:
   * un order.confirmed repetido que llegue tarde (después de una cancelación)
   * no vuelve a consumir un uso ya devuelto.
   */
  async consume(orderId: string): Promise<string> {
    const moved = await this.repository.moveUses(
      orderId,
      ['RESERVED'],
      'CONSUMED',
    );
    return moved > 0 ? 'consumed' : 'nothing-reserved';
  }

  /**
   * El pedido no se completó (rechazado, pago fallido, vencido) o se canceló:
   * los usos vuelven a estar disponibles. Con `includeConsumed` también los
   * de un pedido ya pagado (cancelación con devolución).
   */
  async release(orderId: string, includeConsumed: boolean): Promise<string> {
    const from: RedemptionStatus[] = includeConsumed
      ? ['RESERVED', 'CONSUMED']
      : ['RESERVED'];
    const moved = await this.repository.moveUses(orderId, from, 'RELEASED');
    return moved > 0 ? 'released' : 'nothing-reserved';
  }

  /** Usos apartados por pedidos que nunca se crearon (orders cayó a mitad del checkout). */
  async releaseStale(olderThan: Date): Promise<number> {
    const released = await this.repository.releaseStale(olderThan);
    if (released > 0) {
      this.logger.warn({ msg: 'Usos apartados vencidos liberados', released });
    }
    return released;
  }

  private async evaluate(
    req: QuoteRequest,
    excluded: ReadonlySet<string>,
  ): Promise<Evaluation> {
    const now = this.clock();
    const [categories, automatic, coupon] = await Promise.all([
      this.repository.bookCategories(req.lines.map((l) => l.bookId)),
      this.repository.findAutomatic(now),
      req.couponCode ? this.repository.findByCode(req.couponCode) : null,
    ]);
    const lines: PricingLine[] = req.lines.map((l) => ({
      ...l,
      categories: categories.get(l.bookId) ?? [],
    }));
    const known = coupon ? [...automatic, coupon] : automatic;
    const usage = await this.repository.usage(
      known.map((p) => p.id),
      req.customerId,
    );
    const available = (p: PromotionRecord) =>
      !excluded.has(p.id) && withinLimits(p, usage.get(p.id));

    let verdict: CouponVerdict | null = null;
    if (req.couponCode) {
      if (!coupon) verdict = { status: 'NOT_FOUND' };
      else if (!isLive(coupon, now)) verdict = { status: 'INACTIVE' };
      else if (!available(coupon)) verdict = { status: 'EXHAUSTED' };
    }
    const usableCoupon = coupon && verdict === null ? [coupon] : [];
    const candidates = [...automatic.filter(available), ...usableCoupon];
    const result = price(lines, candidates, MIN_PAYABLE_CENTS);
    const itemDiscounts = result.discounts.map((d) => ({
      ...d,
      appliesTo: 'ITEMS' as const,
    }));
    const shipping = freeShipping(candidates, lines, req.shippingCents);

    if (coupon && verdict === null) {
      verdict = isFreeShipping(coupon)
        ? this.freeShippingVerdict(coupon, lines, shipping, req.shippingCents)
        : {
            status: itemDiscounts.some((d) => d.promotionId === coupon.id)
              ? 'APPLIED'
              : discountAlone(coupon, lines) > 0
                ? 'NOT_BEST'
                : 'NOT_ELIGIBLE',
          };
    }

    const applied = shipping ? [...itemDiscounts, shipping] : itemDiscounts;
    const byId = new Map(candidates.map((p) => [p.id, p]));
    return {
      quote: buildQuote(
        result.subtotalCents,
        itemDiscounts,
        req.shippingCents,
        shipping,
        req.couponCode && verdict
          ? couponResult(req.couponCode, verdict.status, verdict.message)
          : null,
      ),
      uses: applied.map((discount) => {
        const p = byId.get(discount.promotionId);
        return {
          discount,
          maxUses: p?.maxUses ?? null,
          maxUsesPerCustomer: p?.maxUsesPerCustomer ?? null,
        };
      }),
    };
  }

  /** Qué pasó con un cupón de envío gratis. */
  private freeShippingVerdict(
    coupon: PromotionRecord,
    lines: readonly PricingLine[],
    chosen: AppliedDiscount | null,
    shippingCents: number | null,
  ): CouponVerdict {
    if (chosen?.promotionId === coupon.id) {
      return { status: 'APPLIED' };
    }
    if (!freeShippingEligible(coupon, lines)) {
      return { status: 'NOT_ELIGIBLE' };
    }
    if (shippingCents === null) {
      return {
        status: 'NOT_ELIGIBLE',
        message: 'Elige una dirección de envío para aplicar el envío gratis',
      };
    }
    return chosen
      ? { status: 'NOT_BEST', message: 'El envío ya es gratis con otra promoción' }
      : { status: 'NOT_ELIGIBLE', message: 'Este pedido no paga envío' };
  }
}
