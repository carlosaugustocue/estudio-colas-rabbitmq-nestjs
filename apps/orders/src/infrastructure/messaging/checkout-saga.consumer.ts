import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  PAYMENT_EVENTS,
  RESERVATION_EVENTS,
  paymentFailedSchema,
  paymentSucceededSchema,
  stockReservationFailedSchema,
  stockReservedSchema,
} from '@bookstore/contracts';
import {
  consumeMessage,
  quorumQueueWithDeadLetter,
} from '@bookstore/messaging';
import { CheckoutSagaService } from '../../domain/checkout-saga.service.js';

export const CHECKOUT_SAGA_QUEUE = 'orders.saga';

/** Respuestas de inventory y payments que hacen avanzar la saga. Una cola, cuatro bindings. */
@Injectable()
export class CheckoutSagaConsumer {
  private readonly logger = new Logger(CheckoutSagaConsumer.name);

  constructor(private readonly saga: CheckoutSagaService) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: [
      RESERVATION_EVENTS.RESERVED,
      RESERVATION_EVENTS.RESERVATION_FAILED,
      PAYMENT_EVENTS.SUCCEEDED,
      PAYMENT_EVENTS.FAILED,
    ],
    queue: CHECKOUT_SAGA_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(CHECKOUT_SAGA_QUEUE),
  })
  handle(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    switch (msg.fields.routingKey) {
      case RESERVATION_EVENTS.RESERVED:
        return consumeMessage(
          this.logger,
          msg,
          stockReservedSchema,
          payload,
          (e, meta) => this.saga.onStockReserved(e, meta),
        );
      case RESERVATION_EVENTS.RESERVATION_FAILED:
        return consumeMessage(
          this.logger,
          msg,
          stockReservationFailedSchema,
          payload,
          (e, meta) => this.saga.onStockReservationFailed(e, meta),
        );
      case PAYMENT_EVENTS.SUCCEEDED:
        return consumeMessage(
          this.logger,
          msg,
          paymentSucceededSchema,
          payload,
          (e, meta) => this.saga.onPaymentSucceeded(e, meta),
        );
      case PAYMENT_EVENTS.FAILED:
        return consumeMessage(
          this.logger,
          msg,
          paymentFailedSchema,
          payload,
          (e, meta) => this.saga.onPaymentFailed(e, meta),
        );
      default:
        this.logger.warn({
          msg: 'Evento inesperado → DLQ',
          routingKey: msg.fields.routingKey,
        });
        return Promise.resolve(new Nack(false));
    }
  }
}
