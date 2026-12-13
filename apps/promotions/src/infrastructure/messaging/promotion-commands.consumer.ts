import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  PROMOTION_COMMANDS,
  releasePromotionsCommandSchema,
} from '@bookstore/contracts';
import {
  MessageConsumer,
  quorumQueueWithDeadLetter,
} from '@bookstore/messaging';
import { PricingService } from '../../domain/pricing.service.js';

export const PROMOTIONS_COMMANDS_QUEUE = 'promotions.commands';

/** orders apartó usos pero no llegó a crear el pedido: se devuelven. */
@Injectable()
export class PromotionCommandsConsumer {
  private readonly logger = new Logger(PromotionCommandsConsumer.name);

  constructor(
    private readonly consumer: MessageConsumer,
    private readonly pricing: PricingService,
  ) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.COMMANDS,
    routingKey: PROMOTION_COMMANDS.RELEASE,
    queue: PROMOTIONS_COMMANDS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(PROMOTIONS_COMMANDS_QUEUE),
  })
  handle(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    return this.consumer.consume({
      logger: this.logger,
      queue: PROMOTIONS_COMMANDS_QUEUE,
      message: msg,
      schema: releasePromotionsCommandSchema,
      payload,
      handler: ({ orderId }) => this.pricing.release(orderId, false),
    });
  }
}
