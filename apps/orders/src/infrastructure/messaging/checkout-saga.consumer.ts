import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import { z } from 'zod';
import {
  EXCHANGES,
  PAYMENT_EVENTS,
  RESERVATION_EVENTS,
  paymentFailedSchema,
  paymentRefundFailedSchema,
  paymentRefundedSchema,
  paymentSucceededSchema,
  stockReservationFailedSchema,
  stockReservedSchema,
  type MessageMetadata,
} from '@bookstore/contracts';
import {
  MessageConsumer,
  quorumQueueWithDeadLetter,
} from '@bookstore/messaging';
import { CheckoutSagaService } from '../../domain/checkout-saga.service.js';
import { PAYMENT_DEADLINES_QUEUE } from './rabbit-saga.messenger.js';

export const CHECKOUT_SAGA_QUEUE = 'orders.saga';

interface Route<S extends z.ZodType> {
  schema: S;
  handle: (data: z.infer<S>, meta: MessageMetadata) => Promise<string>;
}

const route = <S extends z.ZodType>(
  schema: S,
  handle: Route<S>['handle'],
): Route<z.ZodType> => ({ schema, handle }) as Route<z.ZodType>;

const paymentDeadlineSchema = z.object({ orderId: z.uuid() });

/** Respuestas de inventory y payments que hacen avanzar la saga, más los plazos de pago vencidos. */
@Injectable()
export class CheckoutSagaConsumer {
  private readonly logger = new Logger(CheckoutSagaConsumer.name);
  private readonly routes: Record<string, Route<z.ZodType>>;

  constructor(
    private readonly consumer: MessageConsumer,
    private readonly saga: CheckoutSagaService,
  ) {
    this.routes = {
      [RESERVATION_EVENTS.RESERVED]: route(stockReservedSchema, (e, m) =>
        saga.onStockReserved(e, m),
      ),
      [RESERVATION_EVENTS.RESERVATION_FAILED]: route(
        stockReservationFailedSchema,
        (e, m) => saga.onStockReservationFailed(e, m),
      ),
      [PAYMENT_EVENTS.SUCCEEDED]: route(paymentSucceededSchema, (e, m) =>
        saga.onPaymentSucceeded(e, m),
      ),
      [PAYMENT_EVENTS.FAILED]: route(paymentFailedSchema, (e, m) =>
        saga.onPaymentFailed(e, m),
      ),
      [PAYMENT_EVENTS.REFUNDED]: route(paymentRefundedSchema, (e, m) =>
        saga.onPaymentRefunded(e, m),
      ),
      [PAYMENT_EVENTS.REFUND_FAILED]: route(paymentRefundFailedSchema, (e, m) =>
        saga.onPaymentRefundFailed(e, m),
      ),
    };
  }

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: [
      RESERVATION_EVENTS.RESERVED,
      RESERVATION_EVENTS.RESERVATION_FAILED,
      PAYMENT_EVENTS.SUCCEEDED,
      PAYMENT_EVENTS.FAILED,
      PAYMENT_EVENTS.REFUNDED,
      PAYMENT_EVENTS.REFUND_FAILED,
    ],
    queue: CHECKOUT_SAGA_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(CHECKOUT_SAGA_QUEUE),
  })
  handle(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    const target = this.routes[msg.fields.routingKey];
    if (!target) {
      this.logger.warn({
        msg: 'Evento inesperado → DLQ',
        routingKey: msg.fields.routingKey,
      });
      return Promise.resolve(new Nack(false));
    }
    return this.consumer.consume({
      logger: this.logger,
      queue: CHECKOUT_SAGA_QUEUE,
      message: msg,
      schema: target.schema,
      payload,
      handler: (data, meta) => target.handle(data, meta),
    });
  }

  /** Llegan aquí desde la cola de temporizadores cuando vence el plazo de pago. */
  @RabbitSubscribe({
    queue: PAYMENT_DEADLINES_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(PAYMENT_DEADLINES_QUEUE),
  })
  onDeadline(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    return this.consumer.consume({
      logger: this.logger,
      queue: PAYMENT_DEADLINES_QUEUE,
      message: msg,
      schema: paymentDeadlineSchema,
      payload,
      handler: (deadline, meta) => this.saga.onPaymentDeadline(deadline, meta),
    });
  }
}
