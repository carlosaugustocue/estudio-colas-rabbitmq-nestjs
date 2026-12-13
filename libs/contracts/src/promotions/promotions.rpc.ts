import { z } from 'zod';
import { categorySlugSchema } from '../catalog/catalog.rpc.js';
import { actorSchema, paginationSchema } from '../common/common.schemas.js';
import { MAX_CART_LINES, MAX_UNITS_PER_LINE } from '../orders/cart-limits.js';

export const PROMOTIONS_RPC = {
  CREATE: 'promotions.create',
  UPDATE: 'promotions.update',
  SET_ACTIVE: 'promotions.set-active',
  GET: 'promotions.get',
  LIST: 'promotions.list',
  /** Cuánto descuento tendría un carrito (no aparta nada). */
  QUOTE: 'promotions.quote',
  /** Calcula el descuento de un pedido y aparta los usos de cada promoción. */
  RESERVE: 'promotions.reserve',
} as const;

export const PROMOTION_COMMANDS = {
  /** orders no llegó a crear el pedido: los usos apartados se devuelven. */
  RELEASE: 'promotions.release',
} as const;

/**
 * Un pedido nunca queda gratis ni por debajo de esto: la pasarela no cobra
 * montos simbólicos. El descuento se recorta para respetarlo.
 */
export const MIN_PAYABLE_CENTS = 100_000;

/** Código de cupón: se guarda y se compara en mayúsculas. */
export const couponCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9_-]{3,32}$/, 'Código de 3 a 32 letras, números, - o _');

export const promotionRuleSchema = z.discriminatedUnion('kind', [
  /** Porcentaje sobre los libros a los que aplica, con tope opcional. */
  z.object({
    kind: z.literal('PERCENT'),
    percent: z.number().int().min(1).max(90),
    maxDiscountCents: z.number().int().positive().nullable().default(null),
  }),
  /** Monto fijo (repartido entre los libros a los que aplica). */
  z.object({
    kind: z.literal('FIXED_AMOUNT'),
    amountCents: z.number().int().positive(),
  }),
  /** "Lleva X, paga Y": en cada grupo de X unidades, las más baratas salen gratis. */
  z.object({
    kind: z.literal('BUY_X_PAY_Y'),
    buy: z.number().int().min(2).max(10),
    pay: z.number().int().min(1).max(9),
  }),
  /**
   * Envío gratis. No compite con las de los libros: descuenta el envío y se
   * suma a ellas. Con `minSubtotalCents` es el clásico "envío gratis desde X".
   */
  z.object({ kind: z.literal('FREE_SHIPPING') }),
]);
export type PromotionRule = z.infer<typeof promotionRuleSchema>;

/** A qué libros aplica. Sin categorías ni libros: a todo el pedido. */
export const promotionScopeSchema = z.object({
  categories: z.array(categorySlugSchema).max(20).default([]),
  bookIds: z.array(z.uuid()).max(100).default([]),
});
export type PromotionScope = z.infer<typeof promotionScopeSchema>;

export const promotionDefinitionSchema = z
  .object({
    name: z.string().trim().min(3).max(120),
    /** Con código es un cupón que el cliente escribe; sin código se aplica sola. */
    code: couponCodeSchema.nullable().default(null),
    rule: promotionRuleSchema,
    scope: promotionScopeSchema.default({ categories: [], bookIds: [] }),
    /** Subtotal mínimo del pedido para que aplique. */
    minSubtotalCents: z.number().int().min(0).default(0),
    /** Si se acumula con otras acumulables. Una no acumulable va siempre sola. */
    stackable: z.boolean().default(false),
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    /** Usos totales (null = sin límite). */
    maxUses: z.number().int().positive().nullable().default(null),
    /** Usos por cliente (null = sin límite). */
    maxUsesPerCustomer: z.number().int().positive().nullable().default(null),
  })
  .superRefine((p, ctx) => {
    if (Date.parse(p.endsAt) <= Date.parse(p.startsAt)) {
      ctx.addIssue({
        code: 'custom',
        path: ['endsAt'],
        message: 'Debe ser posterior a startsAt',
      });
    }
    if (p.rule.kind === 'BUY_X_PAY_Y' && p.rule.pay >= p.rule.buy) {
      ctx.addIssue({
        code: 'custom',
        path: ['rule', 'pay'],
        message: 'Debe ser menor que buy',
      });
    }
  });
export type PromotionDefinition = z.infer<typeof promotionDefinitionSchema>;

export const createPromotionRequestSchema = z.object({
  actor: actorSchema,
  definition: promotionDefinitionSchema,
});
export type CreatePromotionRequest = z.infer<
  typeof createPromotionRequestSchema
>;

/** Reemplaza la definición completa. `version` evita pisar cambios de otro admin. */
export const updatePromotionRequestSchema = z.object({
  actor: actorSchema,
  id: z.uuid(),
  version: z.number().int().positive(),
  definition: promotionDefinitionSchema,
});
export type UpdatePromotionRequest = z.infer<
  typeof updatePromotionRequestSchema
>;

export const setPromotionActiveRequestSchema = z.object({
  actor: actorSchema,
  id: z.uuid(),
  active: z.boolean(),
});
export type SetPromotionActiveRequest = z.infer<
  typeof setPromotionActiveRequestSchema
>;

export const getPromotionRequestSchema = z.object({
  actor: actorSchema,
  id: z.uuid(),
});
export type GetPromotionRequest = z.infer<typeof getPromotionRequestSchema>;

export const listPromotionsRequestSchema = paginationSchema.extend({
  actor: actorSchema,
});
export type ListPromotionsRequest = z.infer<typeof listPromotionsRequestSchema>;

export interface Promotion extends PromotionDefinition {
  id: string;
  active: boolean;
  /** Usos apartados (pedidos en curso) y consumidos (pedidos confirmados). */
  uses: { reserved: number; consumed: number };
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** Una línea del carrito tal como la ve orders (precio congelado incluido). */
export const pricedLineSchema = z.object({
  bookId: z.uuid(),
  unitPriceCents: z.number().int().positive(),
  quantity: z.number().int().min(1).max(MAX_UNITS_PER_LINE),
});
export type PricedLine = z.infer<typeof pricedLineSchema>;

export const quoteRequestSchema = z.object({
  customerId: z.uuid(),
  couponCode: couponCodeSchema.nullable().default(null),
  lines: z.array(pricedLineSchema).min(1).max(MAX_CART_LINES),
  /** Costo del envío; null si el cliente aún no eligió dirección. */
  shippingCents: z.number().int().min(0).nullable().default(null),
});
export type QuoteRequest = z.infer<typeof quoteRequestSchema>;

export const reservePromotionsRequestSchema = quoteRequestSchema.extend({
  orderId: z.uuid(),
});
export type ReservePromotionsRequest = z.infer<
  typeof reservePromotionsRequestSchema
>;

export const releasePromotionsCommandSchema = z.object({
  orderId: z.uuid(),
  reason: z.string().min(1).max(200),
});
export type ReleasePromotionsCommand = z.infer<
  typeof releasePromotionsCommandSchema
>;

export interface AppliedDiscount {
  promotionId: string;
  name: string;
  code: string | null;
  amountCents: number;
  /** Sobre qué descuenta. Sin el campo (datos de antes de la fase 8): los libros. */
  appliesTo?: 'ITEMS' | 'SHIPPING';
}

/**
 * Qué pasó con el cupón que escribió el cliente:
 * - APPLIED: se aplicó.
 * - NOT_BEST: es válido, pero otra promoción que no se acumula con él da más descuento.
 * - NOT_FOUND / INACTIVE: no existe, está desactivado, aún no empieza o ya venció.
 * - EXHAUSTED: se acabaron sus usos (en total o para este cliente).
 * - NOT_ELIGIBLE: el carrito no cumple sus condiciones (monto mínimo, libros, categorías).
 */
export const COUPON_STATUSES = [
  'APPLIED',
  'NOT_BEST',
  'NOT_FOUND',
  'INACTIVE',
  'EXHAUSTED',
  'NOT_ELIGIBLE',
] as const;
export type CouponStatus = (typeof COUPON_STATUSES)[number];

export interface CouponResult {
  code: string;
  status: CouponStatus;
  message: string;
}

export interface Quote {
  subtotalCents: number;
  /** Descuento sobre los libros (`discounts`). */
  discountCents: number;
  shippingCents: number | null;
  shippingDiscountCents: number;
  shippingDiscount: AppliedDiscount | null;
  /** subtotal - descuento + envío - descuento del envío. */
  totalCents: number;
  discounts: AppliedDiscount[];
  coupon: CouponResult | null;
}
