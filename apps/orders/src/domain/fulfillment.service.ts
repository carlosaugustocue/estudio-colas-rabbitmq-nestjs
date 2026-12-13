import { Inject, Injectable } from '@nestjs/common';
import {
  ORDER_EVENTS,
  rpcFail,
  rpcOk,
  type FulfillmentAction,
  type FulfillOrderRequest,
  type Order,
  type OrderStatus,
  type RpcResult,
} from '@bookstore/contracts';
import { UNIT_OF_WORK, type UnitOfWork } from '@bookstore/common';
import { isStaff, orderEvent } from './orders.service.js';
import {
  ORDERS_PORTS,
  type OrdersRepository,
  type SagaMessenger,
  type TransitionRequest,
} from './ports.js';

interface Step {
  from: readonly OrderStatus[];
  to: OrderStatus;
  event: string;
  verb: string;
  note: (action: FulfillmentAction) => string;
}

/**
 * Lo que pasa después del pago: CONFIRMED → PREPARING → SHIPPED → DELIVERED.
 * Despachar directo desde CONFIRMED también vale (pedidos que salen enseguida).
 */
const STEPS: Record<FulfillmentAction['kind'], Step> = {
  PREPARE: {
    from: ['CONFIRMED'],
    to: 'PREPARING',
    event: ORDER_EVENTS.PREPARING,
    verb: 'preparar',
    note: () => 'Bodega lo está preparando',
  },
  SHIP: {
    from: ['CONFIRMED', 'PREPARING'],
    to: 'SHIPPED',
    event: ORDER_EVENTS.SHIPPED,
    verb: 'despachar',
    note: (a) =>
      a.kind === 'SHIP'
        ? `Despachado con ${a.carrier}, guía ${a.trackingNumber}`
        : 'Despachado',
  },
  DELIVER: {
    from: ['SHIPPED'],
    to: 'DELIVERED',
    event: ORDER_EVENTS.DELIVERED,
    verb: 'marcar como entregado',
    note: () => 'Entregado',
  },
};

/** Bodega (o un admin) mueve el pedido pagado hasta la puerta del cliente. */
@Injectable()
export class FulfillmentService {
  constructor(
    @Inject(ORDERS_PORTS.REPOSITORY) private readonly orders: OrdersRepository,
    @Inject(ORDERS_PORTS.MESSENGER) private readonly messenger: SagaMessenger,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  async fulfill(
    req: FulfillOrderRequest,
    correlationId?: string,
  ): Promise<RpcResult<Order>> {
    // El gateway ya lo exige; aquí se vuelve a mirar (defensa en profundidad).
    if (!isStaff(req.actor)) {
      return rpcFail('FORBIDDEN', 'Solo bodega o un administrador');
    }
    const step = STEPS[req.action.kind];
    const transition: TransitionRequest = {
      orderId: req.orderId,
      from: step.from,
      to: step.to,
      note: step.note(req.action),
      shipment:
        req.action.kind === 'SHIP'
          ? {
              carrier: req.action.carrier,
              trackingNumber: req.action.trackingNumber,
            }
          : undefined,
    };
    // El cambio de estado y su anuncio van juntos (outbox): si se repite la
    // petición ('already'), el evento ya quedó guardado la primera vez.
    const outcome = await this.unitOfWork.run(async () => {
      const result = await this.orders.transition(transition);
      if (result.kind === 'applied') {
        await this.messenger.event(
          step.event,
          orderEvent(result.order, null),
          { correlationId },
        );
      }
      return result;
    });
    if (outcome.kind === 'not-found') {
      return rpcFail('NOT_FOUND', 'Pedido no encontrado');
    }
    if (outcome.kind === 'ignored') {
      return rpcFail(
        'CONFLICT',
        `No se puede ${step.verb} un pedido en estado ${outcome.current}`,
      );
    }
    const order = await this.orders.getOrder(req.orderId);
    return order ? rpcOk(order) : rpcFail('NOT_FOUND', 'Pedido no encontrado');
  }
}
