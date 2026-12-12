import type {
  BookSnapshotEvent,
  CartLine,
  MessageTrace,
  Order,
  OrderStatus,
  OrderSummary,
  Page,
  Pagination,
} from '@bookstore/contracts';

/** Moneda única de la tienda (la multimoneda queda fuera del alcance del proyecto). */
export const STORE_CURRENCY = 'COP';

export type SnapshotOutcome = 'applied' | 'stale';

export type SetCartItemOutcome =
  'ok' | 'book-not-found' | 'book-inactive' | 'too-many-lines';

export interface NewOrder {
  customerId: string;
  paymentToken: string;
  correlationId: string | null;
}

export type CreateOrderOutcome =
  | { kind: 'created'; order: Order }
  | { kind: 'empty-cart' }
  | { kind: 'unavailable'; titles: string[] };

/** Lo que la saga necesita saber del pedido para enviar el siguiente comando. */
export interface SagaOrder {
  id: string;
  customerId: string;
  status: OrderStatus;
  totalCents: number;
  currency: string;
  paymentToken: string | null;
  correlationId: string | null;
  items: { bookId: string; quantity: number }[];
}

export interface TransitionRequest {
  orderId: string;
  from: readonly OrderStatus[];
  to: OrderStatus;
  note: string;
  failureReason?: string;
  /** El token de pago es de un solo uso: se borra cuando ya no hace falta. */
  clearPaymentToken?: boolean;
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
    customerId: string | null,
    pagination: Pagination,
  ): Promise<Page<OrderSummary>>;

  /** Cambio de estado condicional (solo desde `from`) + entrada en el historial. */
  transition(request: TransitionRequest): Promise<TransitionOutcome>;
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
}

export const ORDERS_PORTS = {
  REPOSITORY: Symbol('OrdersRepository'),
  MESSENGER: Symbol('SagaMessenger'),
} as const;
