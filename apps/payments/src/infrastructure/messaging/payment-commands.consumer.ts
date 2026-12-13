import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  PAYMENT_COMMANDS,
  chargePaymentCommandSchema,
  refundPaymentCommandSchema,
} from '@bookstore/contracts';
import {
  MessageConsumer,
  quorumQueueWithDeadLetter,
} from '@bookstore/messaging';
import { PaymentsService } from '../../domain/payments.service.js';

export const PAYMENT_COMMANDS_QUEUE = 'payments.commands';

/**
 * Comandos de orders: cobrar y devolver. Si la pasarela está caída (o su
 * circuito abierto), el handler lanza y el mensaje se reintenta a los 1 s,
 * 5 s y 30 s; en el último intento el servicio se rinde y lo anuncia.
 */
@Injectable()
export class PaymentCommandsConsumer {
  private readonly logger = new Logger(PaymentCommandsConsumer.name);

  constructor(
    private readonly consumer: MessageConsumer,
    private readonly payments: PaymentsService,
  ) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.COMMANDS,
    routingKey: [PAYMENT_COMMANDS.CHARGE, PAYMENT_COMMANDS.REFUND],
    queue: PAYMENT_COMMANDS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(PAYMENT_COMMANDS_QUEUE),
  })
  handle(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    const common = {
      logger: this.logger,
      queue: PAYMENT_COMMANDS_QUEUE,
      message: msg,
      payload,
    };
    if (msg.fields.routingKey === PAYMENT_COMMANDS.REFUND) {
      return this.consumer.consume({
        ...common,
        schema: refundPaymentCommandSchema,
        handler: (cmd, meta, delivery) =>
          this.payments.refund(cmd, meta, delivery),
      });
    }
    return this.consumer.consume({
      ...common,
      schema: chargePaymentCommandSchema,
      handler: (cmd, meta, delivery) =>
        this.payments.charge(cmd, meta, delivery),
    });
  }
}
