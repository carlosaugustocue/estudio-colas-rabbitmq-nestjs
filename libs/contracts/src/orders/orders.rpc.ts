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
  /** Bodega: preparar, despachar (con guía) y marcar entregado. */
  FULFILL_ORDER: 'orders.fulfill-order',
  LIST_ADDRESSES: 'orders.list-addresses',
  SAVE_ADDRESS: 'orders.save-address',
  DELETE_ADDRESS: 'orders.delete-address',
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
  /** Bodega lo está alistando (todavía se puede cancelar, con devolución). */
  'PREPARING',
  /** Salió con la transportadora: ya no se puede cancelar. */
  'SHIPPED',
  'DELIVERED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Estados de un pedido ya cobrado: un pago repetido que llegue tarde no se devuelve. */
export const PAID_STATUSES = [
  'CONFIRMED',
  'PREPARING',
  'SHIPPED',
  'DELIVERED',
] as const satisfies readonly OrderStatus[];

/** Cuántas direcciones puede guardar un cliente. */
export const MAX_ADDRESSES = 10;

/** Dirección de envío (Colombia). Se copia al pedido: editarla después no cambia pedidos hechos. */
export const shippingAddressSchema = z.object({
  recipientName: z.string().trim().min(3).max(120),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ]{7,20}$/, 'Teléfono de 7 a 20 dígitos'),
  line1: z.string().trim().min(5).max(200),
  line2: z.string().trim().max(200).nullable().default(null),
  city: z.string().trim().min(2).max(80),
  department: z.string().trim().min(2).max(80),
  postalCode: z
    .string()
    .trim()
    .regex(/^[0-9]{6}$/, 'Código postal de 6 dígitos')
    .nullable()
    .default(null),
  notes: z.string().trim().max(300).nullable().default(null),
});
export type ShippingAddress = z.infer<typeof shippingAddressSchema>;

export interface Address extends ShippingAddress {
  id: string;
  createdAt: string;
  updatedAt: string;
}

export const listAddressesRequestSchema = z.object({ actor: actorSchema });

/** Sin `id` crea una dirección; con `id` reemplaza esa. */
export const saveAddressRequestSchema = z.object({
  actor: actorSchema,
  id: z.uuid().nullable().default(null),
  address: shippingAddressSchema,
});
export type SaveAddressRequest = z.infer<typeof saveAddressRequestSchema>;

export const deleteAddressRequestSchema = z.object({
  actor: actorSchema,
  id: z.uuid(),
});
export type DeleteAddressRequest = z.infer<typeof deleteAddressRequestSchema>;

/** Zona de envío: la ciudad de la bodega sale más barata. */
export const SHIPPING_ZONES = ['LOCAL', 'NATIONAL'] as const;
export type ShippingZone = (typeof SHIPPING_ZONES)[number];

/** Lo que hace bodega con un pedido pagado, en orden. */
export const fulfillmentActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('PREPARE') }),
  z.object({
    kind: z.literal('SHIP'),
    carrier: z.string().trim().min(2).max(60),
    trackingNumber: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{4,40}$/, 'Guía de 4 a 40 letras, números o -'),
  }),
  z.object({ kind: z.literal('DELIVER') }),
]);
export type FulfillmentAction = z.infer<typeof fulfillmentActionSchema>;

export const fulfillOrderRequestSchema = z.object({
  actor: actorSchema,
  orderId: z.uuid(),
  action: fulfillmentActionSchema,
});
export type FulfillOrderRequest = z.infer<typeof fulfillOrderRequestSchema>;

export interface Shipment {
  carrier: string;
  trackingNumber: string;
  shippedAt: string;
  deliveredAt: string | null;
}

export { MAX_CART_LINES, MAX_UNITS_PER_LINE } from './cart-limits.js';

/** Con `couponCode`, el carrito muestra cómo quedaría con ese cupón (no lo aparta). */
/** Con `addressId`, el carrito incluye el costo de envío a esa dirección. */
export const getCartRequestSchema = z.object({
  actor: actorSchema,
  couponCode: couponCodeSchema.nullable().default(null),
  addressId: z.uuid().nullable().default(null),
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
  /** Una de las direcciones guardadas del cliente. */
  addressId: z.uuid(),
});

export const cancelOrderRequestSchema = z.object({
  actor: actorSchema,
  orderId: z.uuid(),
});

export const getOrderRequestSchema = z.object({
  actor: actorSchema,
  orderId: z.uuid(),
});

/** El cliente ve los suyos; ADMIN y WAREHOUSE ven todos (y filtran por estado para despachar). */
export const listOrdersRequestSchema = paginationSchema.extend({
  actor: actorSchema,
  status: z.enum(ORDER_STATUSES).optional(),
});

export type GetCartRequest = z.infer<typeof getCartRequestSchema>;
export type SetCartItemRequest = z.infer<typeof setCartItemRequestSchema>;
export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;
export type GetOrderRequest = z.infer<typeof getOrderRequestSchema>;
export type ListOrdersRequest = z.infer<typeof listOrdersRequestSchema>;
export type CancelOrderRequest = z.infer<typeof cancelOrderRequestSchema>;
export type ListAddressesRequest = z.infer<typeof listAddressesRequestSchema>;

export interface CartLine {
  bookId: string;
  title: string;
  /** Miniatura de la portada, si el libro tiene. */
  coverUrl: string | null;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
}

export interface Cart {
  items: CartLine[];
  subtotalCents: number;
  discountCents: number;
  /** null hasta que se elige una dirección (?addressId=). */
  shippingCents: number | null;
  shippingDiscountCents: number;
  shippingDiscount: AppliedDiscount | null;
  /** Lo que se pagaría: subtotal - descuentos + envío (si ya se conoce). */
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
  shippingCents: number;
  shippingDiscountCents: number;
  shippingDiscount: AppliedDiscount | null;
  /** Lo que se cobra: subtotal - descuentos + envío - descuento del envío. */
  totalCents: number;
  discounts: AppliedDiscount[];
  couponCode: string | null;
  /** null en pedidos anteriores a los envíos (fase 8). */
  shippingAddress: ShippingAddress | null;
  shippingZone: ShippingZone | null;
  shipment: Shipment | null;
  currency: string;
  failureReason: string | null;
  /** Cada paso de la saga queda registrado: sirve para ver cómo avanzó el pedido. */
  history: OrderHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export type OrderSummary = Omit<Order, 'items' | 'history'>;
