import { Inject, Injectable } from '@nestjs/common';
import {
  INVENTORY_COMMANDS,
  MAX_CART_LINES,
  ORDER_EVENTS,
  PAYMENT_COMMANDS,
  rpcFail,
  rpcOk,
  type Actor,
  type CancelOrderRequest,
  type Cart,
  type CartLine,
  type CheckoutRequest,
  type GetOrderRequest,
  type ListOrdersRequest,
  type Order,
  type OrderEventPayload,
  type OrderSummary,
  type Page,
  type RefundPaymentCommand,
  type ReserveStockCommand,
  type RpcResult,
  type SetCartItemRequest,
} from '@bookstore/contracts';
import {
  OPEN_UNPAID,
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
      customerEmail: req.customerEmail,
      paymentMethod: req.payment,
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
    // Si no se paga a tiempo, el plazo vence y libera el stock apartado.
    await this.messenger.schedulePaymentDeadline(order.id, trace);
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

  /**
   * Cancelación por el cliente (o un admin):
   * - sin cobrar todavía → CANCELLED y se libera la reserva. Si el cobro
   *   estaba en vuelo y luego se aprueba, la saga lo devuelve.
   * - ya pagado → CANCELLED, se devuelve el dinero y vuelven las unidades a bodega.
   */
  async cancelOrder(
    req: CancelOrderRequest,
    correlationId?: string,
  ): Promise<RpcResult<Order>> {
    const existing = await this.orders.getOrder(req.orderId);
    if (!existing || !canSee(req.actor, existing)) {
      return rpcFail('NOT_FOUND', 'Pedido no encontrado');
    }
    if (existing.status === 'CANCELLED') {
      // Cancelar es idempotente: la segunda vez no se repite nada.
      return rpcOk(existing);
    }
    const wasPaid = existing.status === 'CONFIRMED';
    const reason =
      req.actor.role === 'ADMIN' && existing.customerId !== req.actor.id
        ? 'Cancelado por un administrador'
        : 'Cancelado por el cliente';
    const cancelled = await this.orders.transition({
      orderId: req.orderId,
      from: wasPaid ? ['CONFIRMED'] : OPEN_UNPAID,
      to: 'CANCELLED',
      note: reason,
      failureReason: reason,
      clearPaymentMethod: true,
    });
    if (cancelled.kind === 'not-found') {
      return rpcFail('NOT_FOUND', 'Pedido no encontrado');
    }
    if (cancelled.kind === 'ignored') {
      return rpcFail(
        'CONFLICT',
        `Un pedido en estado ${cancelled.current} no se puede cancelar`,
      );
    }

    const trace = { correlationId };
    if (wasPaid) {
      const refund: RefundPaymentCommand = { orderId: req.orderId, reason };
      await this.messenger.command(PAYMENT_COMMANDS.REFUND, refund, trace);
      await this.messenger.command(
        INVENTORY_COMMANDS.RESTOCK,
        { orderId: req.orderId, reason },
        trace,
      );
    } else {
      await this.messenger.command(
        INVENTORY_COMMANDS.RELEASE,
        { orderId: req.orderId, reason },
        trace,
      );
    }
    await this.messenger.event(
      ORDER_EVENTS.CANCELLED,
      orderEvent(cancelled.order, reason),
      trace,
    );
    const order = await this.orders.getOrder(req.orderId);
    return order ? rpcOk(order) : rpcFail('NOT_FOUND', 'Pedido no encontrado');
  }
}
