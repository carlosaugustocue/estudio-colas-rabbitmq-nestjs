import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  PAYMENT_COMMANDS,
  chargePaymentCommandSchema,
} from '@bookstore/contracts';
import {
  consumeMessage,
  quorumQueueWithDeadLetter,
} from '@bookstore/messaging';
import { PaymentsService } from '../../domain/payments.service.js';

export const PAYMENT_COMMANDS_QUEUE = 'payments.commands';

/**
 * Comando payment.charge que envía orders. Si la pasarela está caída, el
 * handler lanza y el mensaje vuelve a la cola (hasta 5 entregas, luego DLQ).
 * El reintento con espera progresiva y el circuit breaker llegan en la fase 4.
 */
@Injectable()
export class PaymentCommandsConsumer {
  private readonly logger = new Logger(PaymentCommandsConsumer.name);

  constructor(private readonly payments: PaymentsService) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.COMMANDS,
    routingKey: PAYMENT_COMMANDS.CHARGE,
    queue: PAYMENT_COMMANDS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(PAYMENT_COMMANDS_QUEUE),
  })
  handle(payload: unknown, amqpMsg: ConsumeMessage): Promise<Nack | undefined> {
    return consumeMessage(
      this.logger,
      amqpMsg,
      chargePaymentCommandSchema,
      payload,
      (command, meta) => this.payments.charge(command, meta),
    );
  }
}
