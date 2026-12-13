import type {
  Address,
  BookSnapshotEvent,
  CartLine,
  MessageTrace,
  Order,
  OrderStatus,
  OrderSummary,
  Page,
  Pagination,
  PaymentMethod,
  Quote,
  QuoteRequest,
  ReservePromotionsRequest,
  ShippingAddress,
  ShippingZone,
} from '@bookstore/contracts';

/** Moneda única de la tienda (la multimoneda queda fuera del alcance del proyecto). */
export const STORE_CURRENCY = 'COP';

/** Estados desde los que un resultado de pago todavía se acepta. */
export const AWAITING_PAYMENT = ['STOCK_RESERVED', 'PAYMENT_PENDING'] as const;

/** Estados en los que el pedido sigue abierto y aún no se cobró. */
export const OPEN_UNPAID = ['PENDING', ...AWAITING_PAYMENT] as const;

export type SnapshotOutcome = 'applied' | 'stale';

export type SetCartItemOutcome =
  'ok' | 'book-not-found' | 'book-inactive' | 'too-many-lines';

export interface NewOrder {
  id: string;
  customerId: string;
  customerEmail: string;
  paymentMethod: PaymentMethod;
  correlationId: string | null;
  /** Descuentos ya calculados (y apartados) por promotions para estas líneas. */
  pricing: Quote;
  couponCode: string | null;
  /** Las líneas que se cotizaron: si el carrito cambió desde entonces, no se crea. */
  quotedLines: readonly CartLine[];
  /** Copia de la dirección elegida y su zona (el costo ya va en `pricing`). */
  shippingAddress: ShippingAddress;
  shippingZone: ShippingZone;
}

export type SaveAddressOutcome =
  | { kind: 'saved'; address: Address }
  | { kind: 'not-found' }
  | { kind: 'too-many' };

/** Qué pedidos listar: los de un cliente o todos (staff), opcionalmente por estado. */
export interface OrderFilter {
  customerId: string | null;
  status?: OrderStatus;
}

export type CreateOrderOutcome =
  | { kind: 'created'; order: Order }
  | { kind: 'empty-cart' }
  | { kind: 'unavailable'; titles: string[] }
  /** El carrito cambió entre la cotización y la compra (otra pestaña, otro dispositivo). */
  | { kind: 'cart-changed' };

/**
 * Resultado de pedirle algo a promotions:
 * - ok: el cálculo (y, al reservar, los usos ya apartados).
 * - rejected: promotions dijo que no (ej. el cupón se agotó); el mensaje es para el cliente.
 * - unavailable: no respondió a tiempo.
 */
export type PricingOutcome =
  | { kind: 'ok'; quote: Quote }
  | { kind: 'rejected'; message: string }
  | { kind: 'unavailable' };

/** Lo que orders necesita de promotions (RPC). */
export interface PromotionsPricing {
  quote(request: QuoteRequest): Promise<PricingOutcome>;
  reserve(request: ReservePromotionsRequest): Promise<PricingOutcome>;
}

/** Lo que la saga necesita saber del pedido para enviar el siguiente comando. */
export interface SagaOrder {
  id: string;
  customerId: string;
  status: OrderStatus;
  totalCents: number;
  currency: string;
  customerEmail: string | null;
  /** Token de un solo uso de la pasarela (y aceptaciones de Wompi). Nunca la tarjeta. */
  paymentMethod: PaymentMethod | null;
  correlationId: string | null;
  items: { bookId: string; quantity: number }[];
  /** Transportadora y guía, una vez despachado. */
  shipment: { carrier: string; trackingNumber: string } | null;
}

export interface TransitionRequest {
  orderId: string;
  from: readonly OrderStatus[];
  to: OrderStatus;
  note: string;
  failureReason?: string;
  /** El token de pago es de un solo uso: se borra cuando ya no hace falta. */
  clearPaymentMethod?: boolean;
  /** Al pasar a SHIPPED: transportadora y guía (y la fecha de despacho). */
  shipment?: { carrier: string; trackingNumber: string };
}

/**
 * - applied: el pedido pasó al estado pedido.
 * - already: ya estaba en ese estado (un intento anterior cambió el estado
 *   pero no alcanzó a publicar el mensaje siguiente): se vuelve a publicar.
 * - ignored: está en otro estado; el evento llega tarde o no aplica.
 */
export type TransitionOutcome =
  | { kind: 'applied' | 'already'; order: SagaOrder }
  | { kind: 'ignored'; current: OrderStatus }
  | { kind: 'not-found' };

export interface OrdersRepository {
  applyBookSnapshot(snapshot: BookSnapshotEvent): Promise<SnapshotOutcome>;

  getCart(customerId: string): Promise<CartLine[]>;
  setCartItem(
    customerId: string,
    bookId: string,
    quantity: number,
    maxLines: number,
  ): Promise<SetCartItemOutcome>;
  clearCart(customerId: string): Promise<void>;

  /** En una transacción: copia el carrito al pedido (con precios congelados) y lo vacía. */
  createOrderFromCart(order: NewOrder): Promise<CreateOrderOutcome>;
  getOrder(orderId: string): Promise<Order | null>;
  listOrders(
    filter: OrderFilter,
    pagination: Pagination,
  ): Promise<Page<OrderSummary>>;

  listAddresses(customerId: string): Promise<Address[]>;
  getAddress(customerId: string, id: string): Promise<Address | null>;
  /** Crea (id null) o reemplaza una dirección del cliente, con tope de direcciones. */
  saveAddress(
    customerId: string,
    id: string | null,
    address: ShippingAddress,
    max: number,
  ): Promise<SaveAddressOutcome>;
  deleteAddress(customerId: string, id: string): Promise<boolean>;

  /** Cambio de estado condicional (solo desde `from`) + entrada en el historial. */
  transition(request: TransitionRequest): Promise<TransitionOutcome>;
  /** Anota algo en el historial sin cambiar el estado. Inbox por `messageId`: anotar dos veces no duplica. */
  addNote(orderId: string, note: string, messageId: string): Promise<boolean>;
}

export interface SagaMessenger {
  /** Comando a otro servicio (bookstore.commands). */
  command(
    routingKey: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void>;
  /** Anuncio para quien quiera escuchar (bookstore.events). */
  event(
    routingKey: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void>;
  /** Programa el vencimiento del plazo de pago del pedido. */
  schedulePaymentDeadline(orderId: string, trace: MessageTrace): Promise<void>;
}

export const ORDERS_PORTS = {
  REPOSITORY: Symbol('OrdersRepository'),
  MESSENGER: Symbol('SagaMessenger'),
  PROMOTIONS: Symbol('PromotionsPricing'),
  SHIPPING_RATES: Symbol('ShippingRates'),
} as const;
