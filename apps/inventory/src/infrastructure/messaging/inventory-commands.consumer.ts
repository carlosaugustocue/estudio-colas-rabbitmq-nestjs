import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  INVENTORY_COMMANDS,
  commitStockCommandSchema,
  releaseStockCommandSchema,
  reserveStockCommandSchema,
} from '@bookstore/contracts';
import {
  consumeMessage,
  quorumQueueWithDeadLetter,
} from '@bookstore/messaging';
import {
  INVENTORY_COMMANDS_CONSUMER,
  ReservationsService,
} from '../../domain/reservations.service.js';

export const INVENTORY_COMMANDS_QUEUE = INVENTORY_COMMANDS_CONSUMER;

/**
 * Comandos que orders (el orquestador de la saga) envía a inventory por
 * bookstore.commands. Una cola, tres bindings; se despacha por routing key.
 */
@Injectable()
export class InventoryCommandsConsumer {
  private readonly logger = new Logger(InventoryCommandsConsumer.name);

  constructor(private readonly reservations: ReservationsService) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.COMMANDS,
    routingKey: Object.values(INVENTORY_COMMANDS),
    queue: INVENTORY_COMMANDS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(INVENTORY_COMMANDS_QUEUE),
  })
  handle(payload: unknown, amqpMsg: ConsumeMessage): Promise<Nack | undefined> {
    switch (amqpMsg.fields.routingKey) {
      case INVENTORY_COMMANDS.RESERVE:
        return consumeMessage(
          this.logger,
          amqpMsg,
          reserveStockCommandSchema,
          payload,
          (cmd, meta) => this.reservations.reserve(cmd, meta),
        );
      case INVENTORY_COMMANDS.COMMIT:
        return consumeMessage(
          this.logger,
          amqpMsg,
          commitStockCommandSchema,
          payload,
          (cmd, meta) => this.reservations.commit(cmd, meta),
        );
      case INVENTORY_COMMANDS.RELEASE:
        return consumeMessage(
          this.logger,
          amqpMsg,
          releaseStockCommandSchema,
          payload,
          (cmd, meta) => this.reservations.release(cmd, meta),
        );
      default:
        this.logger.warn({
          msg: 'Comando desconocido → DLQ',
          routingKey: amqpMsg.fields.routingKey,
        });
        return Promise.resolve(new Nack(false));
    }
  }
}
