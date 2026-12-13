import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  BOOK_SNAPSHOT_EVENTS,
  EXCHANGES,
  bookSnapshotEventSchema,
} from '@bookstore/contracts';
import {
  MessageConsumer,
  quorumQueueWithDeadLetter,
} from '@bookstore/messaging';
import {
  CATALOG_BOOKS_CONSUMER,
  InventoryService,
} from '../../domain/inventory.service.js';

export const CATALOG_BOOKS_QUEUE = CATALOG_BOOKS_CONSUMER;

/**
 * Escucha los cambios de libros que anuncia catalog (book.created, updated,
 * deactivated, reactivated) en una sola cola con varios bindings.
 * Inválido → DLQ; error pasajero → reintento; duplicado o versión vieja → ack.
 */
@Injectable()
export class CatalogBooksConsumer {
  private readonly logger = new Logger(CatalogBooksConsumer.name);

  constructor(
    private readonly consumer: MessageConsumer,
    private readonly inventory: InventoryService,
  ) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: [...BOOK_SNAPSHOT_EVENTS],
    queue: CATALOG_BOOKS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(CATALOG_BOOKS_QUEUE),
  })
  handle(payload: unknown, amqpMsg: ConsumeMessage): Promise<Nack | undefined> {
    return this.consumer.consume({
      logger: this.logger,
      queue: CATALOG_BOOKS_QUEUE,
      message: amqpMsg,
      schema: bookSnapshotEventSchema,
      payload,
      handler: (snapshot, meta) =>
        this.inventory.onBookSnapshot(snapshot, meta.messageId),
    });
  }
}
