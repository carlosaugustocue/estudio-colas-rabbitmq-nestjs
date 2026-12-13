import { z } from 'zod';
import { actorSchema, paginationSchema } from '../common/common.schemas.js';
import { paymentMethodSchema } from '../payments/payments.rpc.js';
import {
  couponCodeSchema,
  type AppliedDiscount,
  type CouponResult,
} from '../promotions/promotions.rpc.js';
import { MAX_UNITS_PER_LINE } from './cart-limits.js';

/** Routing keys de bookstore.rpc atendidas por el servicio orders. */
export const ORDERS_RPC = {
  GET_CART: 'orders.get-cart',
  SET_CART_ITEM: 'orders.set-cart-item',
  CLEAR_CART: 'orders.clear-cart',
  CHECKOUT: 'orders.checkout',
  GET_ORDER: 'orders.get-order',
  LIST_ORDERS: 'orders.list-orders',
  CANCEL_ORDER: 'orders.cancel-order',
} as const;

export const ORDER_STATUSES = [
  'PENDING',
  'STOCK_RESERVED',
  'PAYMENT_PENDING',
  'CONFIRMED',
  'REJECTED',
  'PAYMENT_FAILED',
  /** Nadie pagó a tiempo: se liberó la reserva. */
  'EXPIRED',
  /** El cliente lo canceló (con reembolso si ya había pagado). */
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export { MAX_CART_LINES, MAX_UNITS_PER_LINE } from './cart-limits.js';

/** Con `couponCode`, el carrito muestra cómo quedaría con ese cupón (no lo aparta). */
export const getCartRequestSchema = z.object({
  actor: actorSchema,
  couponCode: couponCodeSchema.nullable().default(null),
});

/** quantity = 0 quita el libro del carrito. */
export const setCartItemRequestSchema = z.object({
  actor: actorSchema,
  bookId: z.uuid(),
  quantity: z.number().int().min(0).max(MAX_UNITS_PER_LINE),
});

export const clearCartRequestSchema = z.object({ actor: actorSchema });

/**
 * El gateway añade el email del cliente (sale del JWT): algunas pasarelas,
 * como Wompi, lo exigen para cobrar.
 */
export const checkoutRequestSchema = z.object({
  actor: actorSchema,
  customerEmail: z.email(),
  payment: paymentMethodSchema,
  couponCode: couponCodeSchema.nullable().default(null),
});

export const cancelOrderRequestSchema = z.object({
  actor: actorSchema,
  orderId: z.uuid(),
});

export const getOrderRequestSchema = z.object({
  actor: actorSchema,
  orderId: z.uuid(),
});

export const listOrdersRequestSchema = paginationSchema.extend({
  actor: actorSchema,
});

export type GetCartRequest = z.infer<typeof getCartRequestSchema>;
export type SetCartItemRequest = z.infer<typeof setCartItemRequestSchema>;
export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;
export type GetOrderRequest = z.infer<typeof getOrderRequestSchema>;
export type ListOrdersRequest = z.infer<typeof listOrdersRequestSchema>;
export type CancelOrderRequest = z.infer<typeof cancelOrderRequestSchema>;

export interface CartLine {
  bookId: string;
  title: string;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
}

export interface Cart {
  items: CartLine[];
  subtotalCents: number;
  discountCents: number;
  /** Lo que se pagaría: subtotal - descuentos. */
  totalCents: number;
  discounts: AppliedDiscount[];
  coupon: CouponResult | null;
  /** false si promotions no respondió: el total aún no incluye descuentos. */
  pricingAvailable: boolean;
  currency: string;
}

export interface OrderHistoryEntry {
  status: OrderStatus;
  note: string;
  at: string;
}

export interface Order {
  id: string;
  customerId: string;
  status: OrderStatus;
  items: CartLine[];
  subtotalCents: number;
  discountCents: number;
  /** Lo que se cobra: subtotal - descuentos. */
  totalCents: number;
  discounts: AppliedDiscount[];
  couponCode: string | null;
  currency: string;
  failureReason: string | null;
  /** Cada paso de la saga queda registrado: sirve para ver cómo avanzó el pedido. */
  history: OrderHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export type OrderSummary = Omit<Order, 'items' | 'history'>;
