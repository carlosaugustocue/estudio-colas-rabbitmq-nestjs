import { Inject, Injectable } from '@nestjs/common';
import {
  INVENTORY_COMMANDS,
  MAX_CART_LINES,
  ORDER_EVENTS,
  rpcFail,
  rpcOk,
  type Actor,
  type Cart,
  type CartLine,
  type CheckoutRequest,
  type GetOrderRequest,
  type ListOrdersRequest,
  type Order,
  type OrderEventPayload,
  type OrderSummary,
  type Page,
  type ReserveStockCommand,
  type RpcResult,
  type SetCartItemRequest,
} from '@bookstore/contracts';
import {
  ORDERS_PORTS,
  STORE_CURRENCY,
  type OrdersRepository,
  type SagaMessenger,
} from './ports.js';

export const toCart = (items: CartLine[]): Cart => ({
  items,
  totalCents: items.reduce((sum, line) => sum + line.lineTotalCents, 0),
  currency: STORE_CURRENCY,
});

export const orderEvent = (
  order: Pick<
    Order,
    'id' | 'customerId' | 'status' | 'totalCents' | 'currency'
  >,
  reason: string | null,
): OrderEventPayload => ({
  orderId: order.id,
  customerId: order.customerId,
  status: order.status,
  totalCents: order.totalCents,
  currency: order.currency,
  reason,
});

const canSee = (actor: Actor, order: Order): boolean =>
  actor.role === 'ADMIN' || order.customerId === actor.id;

/** Carrito y pedidos: lo que el cliente pide por RPC a través del gateway. */
@Injectable()
export class OrdersService {
  constructor(
    @Inject(ORDERS_PORTS.REPOSITORY) private readonly orders: OrdersRepository,
    @Inject(ORDERS_PORTS.MESSENGER) private readonly messenger: SagaMessenger,
  ) {}

  async getCart(actor: Actor): Promise<RpcResult<Cart>> {
    return rpcOk(toCart(await this.orders.getCart(actor.id)));
  }

  async setCartItem(req: SetCartItemRequest): Promise<RpcResult<Cart>> {
    const outcome = await this.orders.setCartItem(
      req.actor.id,
      req.bookId,
      req.quantity,
      MAX_CART_LINES,
    );
    switch (outcome) {
      case 'book-not-found':
        return rpcFail('NOT_FOUND', 'Libro no encontrado');
      case 'book-inactive':
        return rpcFail('CONFLICT', 'El libro no está a la venta');
      case 'too-many-lines':
        return rpcFail(
          'CONFLICT',
          `El carrito admite como máximo ${MAX_CART_LINES} libros distintos`,
        );
      case 'ok':
        return this.getCart(req.actor);
    }
  }

  async clearCart(actor: Actor): Promise<RpcResult<Cart>> {
    await this.orders.clearCart(actor.id);
    return rpcOk(toCart([]));
  }

  /**
   * Crea el pedido y arranca la saga. La respuesta no espera a inventario ni
   * a pagos: el pedido queda PENDING y el cliente consulta cómo avanza.
   */
  async checkout(
    req: CheckoutRequest,
    correlationId?: string,
  ): Promise<RpcResult<Order>> {
    const outcome = await this.orders.createOrderFromCart({
      customerId: req.actor.id,
      paymentToken: req.paymentToken,
      correlationId: correlationId ?? null,
    });
    if (outcome.kind === 'empty-cart') {
      return rpcFail('CONFLICT', 'El carrito está vacío');
    }
    if (outcome.kind === 'unavailable') {
      return rpcFail(
        'CONFLICT',
        `Ya no están a la venta: ${outcome.titles.join(', ')}`,
      );
    }

    const { order } = outcome;
    const trace = { correlationId };
    const reserve: ReserveStockCommand = {
      orderId: order.id,
      items: order.items.map((i) => ({
        bookId: i.bookId,
        quantity: i.quantity,
      })),
    };
    await this.messenger.command(INVENTORY_COMMANDS.RESERVE, reserve, trace);
    await this.messenger.event(
      ORDER_EVENTS.PLACED,
      orderEvent(order, null),
      trace,
    );
    return rpcOk(order);
  }

  async getOrder(req: GetOrderRequest): Promise<RpcResult<Order>> {
    const order = await this.orders.getOrder(req.orderId);
    // Un pedido ajeno responde igual que uno inexistente: no se revela que existe.
    if (!order || !canSee(req.actor, order)) {
      return rpcFail('NOT_FOUND', 'Pedido no encontrado');
    }
    return rpcOk(order);
  }

  async listOrders(
    req: ListOrdersRequest,
  ): Promise<RpcResult<Page<OrderSummary>>> {
    const customerId = req.actor.role === 'ADMIN' ? null : req.actor.id;
    return rpcOk(
      await this.orders.listOrders(customerId, {
        page: req.page,
        pageSize: req.pageSize,
      }),
    );
  }
}
