import { z } from 'zod';
import { actorSchema, paginationSchema } from '../common/common.schemas.js';

/** Routing keys de bookstore.rpc atendidas por el servicio orders. */
export const ORDERS_RPC = {
  GET_CART: 'orders.get-cart',
  SET_CART_ITEM: 'orders.set-cart-item',
  CLEAR_CART: 'orders.clear-cart',
  CHECKOUT: 'orders.checkout',
  GET_ORDER: 'orders.get-order',
  LIST_ORDERS: 'orders.list-orders',
} as const;

export const ORDER_STATUSES = [
  'PENDING',
  'STOCK_RESERVED',
  'PAYMENT_PENDING',
  'CONFIRMED',
  'REJECTED',
  'PAYMENT_FAILED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const MAX_UNITS_PER_LINE = 10;
export const MAX_CART_LINES = 20;

/**
 * Token que entrega la pasarela al tokenizar la tarjeta. El número de la
 * tarjeta nunca pasa por nuestros servicios: el cliente se lo da directamente
 * a la pasarela y nos manda solo este token.
 */
export const paymentTokenSchema = z
  .string()
  .regex(/^tok_[A-Za-z0-9]{16,64}$/, 'token de pago inválido');

export const getCartRequestSchema = z.object({ actor: actorSchema });

/** quantity = 0 quita el libro del carrito. */
export const setCartItemRequestSchema = z.object({
  actor: actorSchema,
  bookId: z.uuid(),
  quantity: z.number().int().min(0).max(MAX_UNITS_PER_LINE),
});

export const clearCartRequestSchema = z.object({ actor: actorSchema });

export const checkoutRequestSchema = z.object({
  actor: actorSchema,
  paymentToken: paymentTokenSchema,
});

export const getOrderRequestSchema = z.object({
  actor: actorSchema,
  orderId: z.uuid(),
});

export const listOrdersRequestSchema = paginationSchema.extend({
  actor: actorSchema,
});

export type SetCartItemRequest = z.infer<typeof setCartItemRequestSchema>;
export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;
export type GetOrderRequest = z.infer<typeof getOrderRequestSchema>;
export type ListOrdersRequest = z.infer<typeof listOrdersRequestSchema>;

export interface CartLine {
  bookId: string;
  title: string;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
}

export interface Cart {
  items: CartLine[];
  totalCents: number;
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
  totalCents: number;
  currency: string;
  failureReason: string | null;
  /** Cada paso de la saga queda registrado: sirve para ver cómo avanzó el pedido. */
  history: OrderHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export type OrderSummary = Omit<Order, 'items' | 'history'>;
