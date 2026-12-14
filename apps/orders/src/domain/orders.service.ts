import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  INVENTORY_COMMANDS,
  MAX_CART_LINES,
  ORDER_EVENTS,
  PAID_STATUSES,
  PAYMENT_COMMANDS,
  PROMOTION_COMMANDS,
  rpcFail,
  rpcOk,
  type Actor,
  type CancelOrderRequest,
  type Cart,
  type CartLine,
  type CheckoutRequest,
  type OrderStatus,
  type ShippingAddress,
  type GetCartRequest,
  type PricedLine,
  type Quote,
  type GetOrderRequest,
  type ListOrdersRequest,
  type MessageTrace,
  type Order,
  type OrderEventPayload,
  type OrderSummary,
  type Page,
  type RefundPaymentCommand,
  type ReleasePromotionsCommand,
  type ReserveStockCommand,
  type RpcResult,
  type SetCartItemRequest,
} from '@bookstore/contracts';
import { UNIT_OF_WORK, type UnitOfWork } from '@bookstore/common';
import {
  OPEN_UNPAID,
  ORDERS_PORTS,
  STORE_CURRENCY,
  type OrdersRepository,
  type PromotionsPricing,
  type SagaMessenger,
} from './ports.js';
import { shippingFor, type ShippingRates } from './shipping.js';

const subtotalOf = (items: readonly CartLine[]): number =>
  items.reduce((sum, line) => sum + line.lineTotalCents, 0);

/**
 * Carrito con descuentos y, si ya hay dirección, con el envío. Sin `quote`
 * (promotions no respondió) va a precio lleno.
 */
export const toCart = (
  items: CartLine[],
  quote: Quote | null,
  shippingCents: number | null = null,
): Cart => {
  const subtotal = subtotalOf(items);
  const shipping = items.length === 0 ? null : shippingCents;
  return {
    items,
    subtotalCents: subtotal,
    discountCents: quote?.discountCents ?? 0,
    shippingCents: shipping,
    shippingDiscountCents: quote?.shippingDiscountCents ?? 0,
    shippingDiscount: quote?.shippingDiscount ?? null,
    totalCents: quote?.totalCents ?? subtotal + (shipping ?? 0),
    discounts: quote?.discounts ?? [],
    coupon: quote?.coupon ?? null,
    pricingAvailable: quote !== null || items.length === 0,
    currency: STORE_CURRENCY,
  };
};

/** La copia que se guarda en el pedido: sin id ni fechas de la libreta. */
const toShippingAddress = (a: ShippingAddress): ShippingAddress => ({
  recipientName: a.recipientName,
  phone: a.phone,
  line1: a.line1,
  line2: a.line2,
  city: a.city,
  department: a.department,
  postalCode: a.postalCode,
  notes: a.notes,
});

const pricedLines = (items: readonly CartLine[]): PricedLine[] =>
  items.map((i) => ({
    bookId: i.bookId,
    unitPriceCents: i.unitPriceCents,
    quantity: i.quantity,
  }));

export const orderEvent = (
  order: Pick<
    Order,
    'id' | 'customerId' | 'status' | 'totalCents' | 'currency'
  > & {
    customerEmail?: string | null;
    shipment?: { carrier: string; trackingNumber: string } | null;
  },
  reason: string | null,
): OrderEventPayload => ({
  orderId: order.id,
  customerId: order.customerId,
  status: order.status,
  totalCents: order.totalCents,
  currency: order.currency,
  reason,
  customerEmail: order.customerEmail ?? null,
  shipment: order.shipment
    ? {
        carrier: order.shipment.carrier,
        trackingNumber: order.shipment.trackingNumber,
      }
    : null,
});

/** ADMIN y WAREHOUSE ven todos los pedidos (bodega necesita la dirección para despachar). */
export const isStaff = (actor: Actor): boolean =>
  actor.role === 'ADMIN' || actor.role === 'WAREHOUSE';

const canSee = (actor: Actor, order: Order): boolean =>
  isStaff(actor) || order.customerId === actor.id;

/** Bodega ve los pedidos pero no los cancela: eso es del cliente o de un admin. */
const canCancel = (actor: Actor, order: Order): boolean =>
  actor.role === 'ADMIN' || order.customerId === actor.id;

/** Desde aquí cancelar implica devolver el dinero y reponer el stock. */
const CANCELLABLE_PAID: readonly OrderStatus[] = ['CONFIRMED', 'PREPARING'];
const isPaid = (status: OrderStatus): boolean =>
  (PAID_STATUSES as readonly OrderStatus[]).includes(status);

/** Carrito y pedidos: lo que el cliente pide por RPC a través del gateway. */
@Injectable()
export class OrdersService {
  constructor(
    @Inject(ORDERS_PORTS.REPOSITORY) private readonly orders: OrdersRepository,
    @Inject(ORDERS_PORTS.MESSENGER) private readonly messenger: SagaMessenger,
    @Inject(ORDERS_PORTS.PROMOTIONS)
    private readonly promotions: PromotionsPricing,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(ORDERS_PORTS.SHIPPING_RATES)
    private readonly rates: ShippingRates,
  ) {}

  async getCart(req: GetCartRequest): Promise<RpcResult<Cart>> {
    let shippingCents: number | null = null;
    if (req.addressId) {
      const address = await this.orders.getAddress(req.actor.id, req.addressId);
      if (!address) {
        return rpcFail('NOT_FOUND', 'Dirección no encontrada');
      }
      shippingCents = shippingFor(address, this.rates).cents;
    }
    return rpcOk(
      await this.pricedCart(req.actor, req.couponCode, shippingCents),
    );
  }

  /** El carrito con sus descuentos. Si promotions no responde, se muestra a precio lleno. */
  private async pricedCart(
    actor: Actor,
    couponCode: string | null,
    shippingCents: number | null = null,
  ): Promise<Cart> {
    const items = await this.orders.getCart(actor.id);
    if (items.length === 0) {
      return toCart(items, null);
    }
    const outcome = await this.promotions.quote({
      customerId: actor.id,
      couponCode,
      lines: pricedLines(items),
      shippingCents,
    });
    return toCart(
      items,
      outcome.kind === 'ok' ? outcome.quote : null,
      shippingCents,
    );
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
        return rpcOk(await this.pricedCart(req.actor, null));
    }
  }

  async clearCart(actor: Actor): Promise<RpcResult<Cart>> {
    await this.orders.clearCart(actor.id);
    return rpcOk(toCart([], null));
  }

  /**
   * Crea el pedido y arranca la saga. La respuesta no espera a inventario ni
   * a pagos: el pedido queda PENDING y el cliente consulta cómo avanza.
   */
  async checkout(
    req: CheckoutRequest,
    correlationId?: string,
  ): Promise<RpcResult<Order>> {
    // El gateway lo toma del token y el interceptor de identidad comprueba
    // que el token firmado lo respalde: nadie se lo salta diciéndolo.
    if (req.actor.emailVerified !== true) {
      return rpcFail(
        'EMAIL_NOT_VERIFIED',
        'Confirma tu email antes de comprar: te enviamos un enlace al registrarte',
      );
    }
    const items = await this.orders.getCart(req.actor.id);
    if (items.length === 0) {
      return rpcFail('CONFLICT', 'El carrito está vacío');
    }
    const address = await this.orders.getAddress(req.actor.id, req.addressId);
    if (!address) {
      return rpcFail('NOT_FOUND', 'Dirección no encontrada');
    }
    const shipping = shippingFor(address, this.rates);

    // Primero los descuentos: promotions los calcula y aparta los usos de los
    // cupones para este pedido. Sin respuesta no se vende: el cliente vería un
    // total distinto al que se le cobra.
    const orderId = randomUUID();
    const pricing = await this.promotions.reserve({
      orderId,
      customerId: req.actor.id,
      couponCode: req.couponCode,
      lines: pricedLines(items),
      shippingCents: shipping.cents,
    });
    if (pricing.kind === 'unavailable') {
      return rpcFail(
        'UNAVAILABLE',
        'No pudimos calcular los descuentos; intenta de nuevo en un momento',
      );
    }
    if (pricing.kind === 'rejected') {
      return rpcFail('CONFLICT', pricing.message);
    }

    // Una sola unidad de trabajo: el pedido y los mensajes que arrancan la
    // saga (o, si no se creó, la devolución de los cupones) se guardan juntos.
    const trace = { correlationId };
    const outcome = await this.unitOfWork.run(async () => {
      const result = await this.orders.createOrderFromCart({
        id: orderId,
        customerId: req.actor.id,
        customerEmail: req.customerEmail,
        paymentMethod: req.payment,
        correlationId: correlationId ?? null,
        pricing: pricing.quote,
        couponCode: req.couponCode,
        quotedLines: items,
        shippingAddress: toShippingAddress(address),
        shippingZone: shipping.zone,
      });
      if (result.kind === 'created') {
        await this.startSaga(result.order, req.customerEmail, trace);
      } else {
        await this.releasePromotions(
          orderId,
          pricing.quote,
          result.kind,
          correlationId,
        );
      }
      return result;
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
    if (outcome.kind === 'cart-changed') {
      return rpcFail(
        'CONFLICT',
        'Tu carrito cambió mientras comprabas; revisa el total e intenta de nuevo',
      );
    }
    return rpcOk(outcome.order);
  }

  /** Reserva de stock, plazo de pago y anuncio del pedido. */
  private async startSaga(
    order: Order,
    customerEmail: string,
    trace: MessageTrace,
  ): Promise<void> {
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
      orderEvent({ ...order, customerEmail }, null),
      trace,
    );
  }

  /** El pedido no se creó: los usos de cupón apartados se devuelven. */
  private async releasePromotions(
    orderId: string,
    quote: Quote,
    reason: string,
    correlationId?: string,
  ): Promise<void> {
    if (quote.discounts.length === 0) {
      return;
    }
    const command: ReleasePromotionsCommand = {
      orderId,
      reason: `Pedido no creado (${reason})`,
    };
    await this.messenger.command(PROMOTION_COMMANDS.RELEASE, command, {
      correlationId,
    });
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
    const customerId = isStaff(req.actor) ? null : req.actor.id;
    return rpcOk(
      await this.orders.listOrders(
        { customerId, status: req.status },
        { page: req.page, pageSize: req.pageSize },
      ),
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
    if (!canCancel(req.actor, existing)) {
      return rpcFail('FORBIDDEN', 'Bodega no cancela pedidos');
    }
    if (existing.status === 'CANCELLED') {
      // Cancelar es idempotente: la segunda vez no se repite nada.
      return rpcOk(existing);
    }
    const wasPaid = isPaid(existing.status);
    const reason =
      req.actor.role === 'ADMIN' && existing.customerId !== req.actor.id
        ? 'Cancelado por un administrador'
        : 'Cancelado por el cliente';
    // El cambio de estado y sus compensaciones (devolución, stock) van juntos.
    const cancelled = await this.unitOfWork.run(async () => {
      const result = await this.orders.transition({
        orderId: req.orderId,
        from: wasPaid ? CANCELLABLE_PAID : OPEN_UNPAID,
        to: 'CANCELLED',
        note: reason,
        failureReason: reason,
        clearPaymentMethod: true,
      });
      if (result.kind === 'applied' || result.kind === 'already') {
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
          orderEvent(result.order, reason),
          trace,
        );
      }
      return result;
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

    const order = await this.orders.getOrder(req.orderId);
    return order ? rpcOk(order) : rpcFail('NOT_FOUND', 'Pedido no encontrado');
  }
}
