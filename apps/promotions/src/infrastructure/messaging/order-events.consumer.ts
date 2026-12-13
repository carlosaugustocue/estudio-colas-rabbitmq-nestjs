import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  ORDER_EVENTS,
  orderEventSchema,
} from '@bookstore/contracts';
import {
  MessageConsumer,
  quorumQueueWithDeadLetter,
} from '@bookstore/messaging';
import { PricingService } from '../../domain/pricing.service.js';

export const PROMOTIONS_ORDER_EVENTS_QUEUE = 'promotions.order-events';

/** Pedidos que terminaron sin venta: sus usos se devuelven. */
const CLOSED_UNSOLD: readonly string[] = [
  ORDER_EVENTS.REJECTED,
  ORDER_EVENTS.PAYMENT_FAILED,
  ORDER_EVENTS.EXPIRED,
];

/**
 * Coreografía: orders anuncia qué pasó con el pedido y promotions decide qué
 * hacer con los usos apartados. orders no sabe que promotions escucha.
 * Cada transición es condicional (solo desde ciertos estados): repetir un
 * evento no cambia nada.
 */
@Injectable()
export class OrderEventsConsumer {
  private readonly logger = new Logger(OrderEventsConsumer.name);

  constructor(
    private readonly consumer: MessageConsumer,
    private readonly pricing: PricingService,
  ) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: [
      ORDER_EVENTS.CONFIRMED,
      ORDER_EVENTS.CANCELLED,
      ...CLOSED_UNSOLD,
    ],
    queue: PROMOTIONS_ORDER_EVENTS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(PROMOTIONS_ORDER_EVENTS_QUEUE),
  })
  handle(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    const event = msg.fields.routingKey;
    return this.consumer.consume({
      logger: this.logger,
      queue: PROMOTIONS_ORDER_EVENTS_QUEUE,
      message: msg,
      schema: orderEventSchema,
      payload,
      handler: ({ orderId }) => {
        if (event === ORDER_EVENTS.CONFIRMED) {
          return this.pricing.consume(orderId);
        }
        // Cancelado: también vuelve el uso de un pedido ya pagado (hubo devolución).
        return this.pricing.release(orderId, event === ORDER_EVENTS.CANCELLED);
      },
    });
  }
}
