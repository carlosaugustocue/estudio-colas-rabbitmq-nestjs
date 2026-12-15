import { randomUUID } from 'node:crypto';
import type {
  Address,
  BookSnapshotEvent,
  CartLine,
  MessageTrace,
  Order,
  OrderSummary,
  Page,
  Pagination,
  PaymentMethod,
  QuoteRequest,
  ReservePromotionsRequest,
  ShippingAddress,
} from '@bookstore/contracts';
import { sameLines } from '../same-lines.js';
import {
  STORE_CURRENCY,
  type CreateOrderOutcome,
  type NewOrder,
  type OrderFilter,
  type OrdersRepository,
  type PricingOutcome,
  type PromotionsPricing,
  type SagaMessenger,
  type SagaOrder,
  type SaveAddressOutcome,
  type SetCartItemOutcome,
  type SnapshotOutcome,
  type TransitionOutcome,
  type TransitionRequest,
} from '../ports.js';

interface BookRow {
  bookId: string;
  title: string;
  priceCents: number;
  coverUrl: string | null;
  active: boolean;
  version: number;
}

interface StoredOrder {
  order: Order;
  customerEmail: string | null;
  paymentMethod: PaymentMethod | null;
  correlationId: string | null;
}

/** Repositorio en memoria con las mismas reglas que el de Postgres, solo para tests. */
export class InMemoryOrders implements OrdersRepository {
  readonly books = new Map<string, BookRow>();
  readonly carts = new Map<string, Map<string, number>>();
  readonly orders = new Map<string, StoredOrder>();
  /** customerId → direcciones. */
  readonly addresses = new Map<string, Address[]>();

  async applyBookSnapshot(s: BookSnapshotEvent): Promise<SnapshotOutcome> {
    const current = this.books.get(s.bookId);
    if (current && current.version >= s.version) return 'stale';
    this.books.set(s.bookId, {
      bookId: s.bookId,
      title: s.title,
      priceCents: s.priceCents,
      coverUrl:
        s.coverThumbUrl !== undefined
          ? s.coverThumbUrl
          : (current?.coverUrl ?? null),
      active: s.active,
      version: s.version,
    });
    return 'applied';
  }

  async getCart(customerId: string): Promise<CartLine[]> {
    return [...(this.carts.get(customerId) ?? new Map<string, number>())].map(
      ([bookId, quantity]) => {
        const book = this.books.get(bookId);
        const unitPriceCents = book?.priceCents ?? 0;
        return {
          bookId,
          title: book?.title ?? '',
          coverUrl: book?.coverUrl ?? null,
          unitPriceCents,
          quantity,
          lineTotalCents: unitPriceCents * quantity,
        };
      },
    );
  }

  async setCartItem(
    customerId: string,
    bookId: string,
    quantity: number,
    maxLines: number,
  ): Promise<SetCartItemOutcome> {
    const cart = new Map(this.carts.get(customerId) ?? []);
    if (quantity === 0) {
      cart.delete(bookId);
      this.carts.set(customerId, cart);
      return 'ok';
    }
    const book = this.books.get(bookId);
    if (!book) return 'book-not-found';
    if (!book.active) return 'book-inactive';
    if (!cart.has(bookId) && cart.size >= maxLines) return 'too-many-lines';
    cart.set(bookId, quantity);
    this.carts.set(customerId, cart);
    return 'ok';
  }

  async clearCart(customerId: string): Promise<void> {
    this.carts.delete(customerId);
  }

  async createOrderFromCart(o: NewOrder): Promise<CreateOrderOutcome> {
    const items = await this.getCart(o.customerId);
    if (items.length === 0) return { kind: 'empty-cart' };
    const inactive = items.filter((i) => !this.books.get(i.bookId)?.active);
    if (inactive.length > 0) {
      return { kind: 'unavailable', titles: inactive.map((i) => i.title) };
    }
    if (!sameLines(items, o.quotedLines)) return { kind: 'cart-changed' };
    const now = new Date().toISOString();
    const order: Order = {
      id: o.id,
      customerId: o.customerId,
      status: 'PENDING',
      // Como el repositorio real: las líneas del pedido no guardan la portada.
      items: items.map((line) => ({ ...line, coverUrl: null })),
      subtotalCents: o.pricing.subtotalCents,
      discountCents: o.pricing.discountCents,
      shippingCents: o.pricing.shippingCents ?? 0,
      shippingDiscountCents: o.pricing.shippingDiscountCents,
      shippingDiscount: o.pricing.shippingDiscount,
      totalCents: o.pricing.totalCents,
      discounts: o.pricing.discounts,
      couponCode: o.couponCode,
      shippingAddress: o.shippingAddress,
      shippingZone: o.shippingZone,
      shipment: null,
      currency: STORE_CURRENCY,
      failureReason: null,
      history: [{ status: 'PENDING', note: 'Pedido creado', at: now }],
      createdAt: now,
      updatedAt: now,
    };
    this.orders.set(order.id, {
      order,
      customerEmail: o.customerEmail,
      paymentMethod: o.paymentMethod,
      correlationId: o.correlationId,
    });
    this.carts.delete(o.customerId);
    return { kind: 'created', order };
  }

  async getOrder(orderId: string): Promise<Order | null> {
    return this.orders.get(orderId)?.order ?? null;
  }

  async listOrders(
    { customerId, status }: OrderFilter,
    { page, pageSize }: Pagination,
  ): Promise<Page<OrderSummary>> {
    const all = [...this.orders.values()]
      .map((s) => s.order)
      .filter((o) => customerId === null || o.customerId === customerId)
      .filter((o) => status === undefined || o.status === status);
    const items = all
      .slice((page - 1) * pageSize, page * pageSize)
      .map(({ items: _items, history: _history, ...summary }) => summary);
    return { items, total: all.length, page, pageSize };
  }

  async transition(r: TransitionRequest): Promise<TransitionOutcome> {
    const stored = this.orders.get(r.orderId);
    if (!stored) return { kind: 'not-found' };
    const { order } = stored;
    if (order.status === r.to)
      return { kind: 'already', order: this.saga(stored) };
    if (!r.from.includes(order.status)) {
      return { kind: 'ignored', current: order.status };
    }
    const next: StoredOrder = {
      ...stored,
      paymentMethod: r.clearPaymentMethod ? null : stored.paymentMethod,
      order: {
        ...order,
        status: r.to,
        failureReason: r.failureReason ?? order.failureReason,
        shipment: r.shipment
          ? {
              ...r.shipment,
              shippedAt: new Date().toISOString(),
              deliveredAt: null,
            }
          : order.shipment && r.to === 'DELIVERED'
            ? { ...order.shipment, deliveredAt: new Date().toISOString() }
            : order.shipment,
        history: [
          ...order.history,
          { status: r.to, note: r.note, at: new Date().toISOString() },
        ],
      },
    };
    this.orders.set(r.orderId, next);
    return { kind: 'applied', order: this.saga(next) };
  }

  /** Atajo de los tests: deja un pedido en un estado dado. */
  force(orderId: string, status: Order['status']): void {
    const stored = this.orders.get(orderId);
    if (stored) {
      this.orders.set(orderId, {
        ...stored,
        order: { ...stored.order, status },
      });
    }
  }

  readonly notedMessages = new Set<string>();

  async addNote(
    orderId: string,
    note: string,
    messageId: string,
  ): Promise<boolean> {
    const stored = this.orders.get(orderId);
    if (!stored || this.notedMessages.has(messageId)) return false;
    this.notedMessages.add(messageId);
    const entry = {
      status: stored.order.status,
      note,
      at: new Date().toISOString(),
    };
    this.orders.set(orderId, {
      ...stored,
      order: { ...stored.order, history: [...stored.order.history, entry] },
    });
    return true;
  }

  private saga({
    order,
    customerEmail,
    paymentMethod,
    correlationId,
  }: StoredOrder): SagaOrder {
    return {
      id: order.id,
      customerId: order.customerId,
      status: order.status,
      totalCents: order.totalCents,
      currency: order.currency,
      customerEmail,
      paymentMethod,
      correlationId,
      items: order.items.map((i) => ({
        bookId: i.bookId,
        quantity: i.quantity,
      })),
      shipment: order.shipment
        ? {
            carrier: order.shipment.carrier,
            trackingNumber: order.shipment.trackingNumber,
          }
        : null,
    };
  }

  async listAddresses(customerId: string): Promise<Address[]> {
    return this.addresses.get(customerId) ?? [];
  }

  async getAddress(customerId: string, id: string): Promise<Address | null> {
    return (
      (this.addresses.get(customerId) ?? []).find((a) => a.id === id) ?? null
    );
  }

  async saveAddress(
    customerId: string,
    id: string | null,
    address: ShippingAddress,
    max: number,
  ): Promise<SaveAddressOutcome> {
    const mine = this.addresses.get(customerId) ?? [];
    const now = new Date().toISOString();
    if (id) {
      const current = mine.find((a) => a.id === id);
      if (!current) return { kind: 'not-found' };
      const updated: Address = { ...current, ...address, updatedAt: now };
      this.addresses.set(
        customerId,
        mine.map((a) => (a.id === id ? updated : a)),
      );
      return { kind: 'saved', address: updated };
    }
    if (mine.length >= max) return { kind: 'too-many' };
    const created: Address = {
      ...address,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    this.addresses.set(customerId, [...mine, created]);
    return { kind: 'saved', address: created };
  }

  async deleteAddress(customerId: string, id: string): Promise<boolean> {
    const mine = this.addresses.get(customerId) ?? [];
    const rest = mine.filter((a) => a.id !== id);
    this.addresses.set(customerId, rest);
    return rest.length < mine.length;
  }
}

export interface SentMessage {
  kind: 'command' | 'event' | 'timer';
  routingKey: string;
  payload: object;
  trace: MessageTrace;
}

export class RecordingMessenger implements SagaMessenger {
  readonly sent: SentMessage[] = [];
  /** Hace fallar el próximo envío, como si RabbitMQ no lo aceptara. */
  failNext = false;

  async command(
    routingKey: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void> {
    this.record({ kind: 'command', routingKey, payload, trace });
  }

  async event(
    routingKey: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void> {
    this.record({ kind: 'event', routingKey, payload, trace });
  }

  async schedulePaymentDeadline(
    orderId: string,
    trace: MessageTrace,
  ): Promise<void> {
    this.record({
      kind: 'timer',
      routingKey: 'payment-deadline',
      payload: { orderId },
      trace,
    });
  }

  keys(): string[] {
    return this.sent.map((m) => m.routingKey);
  }

  private record(message: SentMessage): void {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('RabbitMQ no aceptó el mensaje');
    }
    this.sent.push(message);
  }
}

/**
 * promotions de mentira: sin descuentos salvo que el test fije `discountCents`
 * (y un cupón). Recuerda qué se le pidió.
 */
export class FakePromotions implements PromotionsPricing {
  discountCents = 0;
  /** Si el envío sale gratis (cuando hay costo de envío). */
  freeShipping = false;
  next: PricingOutcome['kind'] = 'ok';
  rejectMessage = 'El cupón no existe';
  /** Se ejecuta justo después de calcular (para simular que el carrito cambia). */
  afterReserve: (() => void) | null = null;
  readonly requests: { kind: 'quote' | 'reserve'; request: QuoteRequest }[] =
    [];

  async quote(request: QuoteRequest): Promise<PricingOutcome> {
    this.requests.push({ kind: 'quote', request });
    return this.answer(request);
  }

  async reserve(request: ReservePromotionsRequest): Promise<PricingOutcome> {
    this.requests.push({ kind: 'reserve', request });
    const outcome = this.answer(request);
    this.afterReserve?.();
    return outcome;
  }

  private answer(request: QuoteRequest): PricingOutcome {
    if (this.next === 'unavailable') return { kind: 'unavailable' };
    if (this.next === 'rejected') {
      return { kind: 'rejected', message: this.rejectMessage };
    }
    const subtotal = request.lines.reduce(
      (sum, l) => sum + l.unitPriceCents * l.quantity,
      0,
    );
    const discounts =
      this.discountCents > 0
        ? [
            {
              promotionId: randomUUID(),
              name: 'Promo de prueba',
              code: request.couponCode,
              amountCents: this.discountCents,
            },
          ]
        : [];
    const shipping = request.shippingCents ?? null;
    const shippingDiscount =
      this.freeShipping && shipping
        ? {
            promotionId: randomUUID(),
            name: 'Envío gratis de prueba',
            code: null,
            amountCents: shipping,
            appliesTo: 'SHIPPING' as const,
          }
        : null;
    const shippingDiscountCents = shippingDiscount?.amountCents ?? 0;
    return {
      kind: 'ok',
      quote: {
        subtotalCents: subtotal,
        discountCents: this.discountCents,
        shippingCents: shipping,
        shippingDiscountCents,
        shippingDiscount,
        totalCents:
          subtotal - this.discountCents + (shipping ?? 0) - shippingDiscountCents,
        discounts,
        coupon: request.couponCode
          ? {
              code: request.couponCode,
              status: 'APPLIED',
              message: 'Cupón aplicado',
            }
          : null,
      },
    };
  }
}
