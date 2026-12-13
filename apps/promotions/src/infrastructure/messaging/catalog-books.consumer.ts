import { Inject, Injectable, Logger } from '@nestjs/common';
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
  PROMOTIONS_PORTS,
  type PromotionsRepository,
} from '../../domain/ports.js';

export const PROMOTIONS_CATALOG_BOOKS_QUEUE = 'promotions.catalog-books';

/**
 * Tercera cola enlazada a los mismos eventos book.* (con inventory y orders):
 * promotions guarda las categorías de cada libro para las promociones por
 * categoría. La versión basta para ser idempotente.
 */
@Injectable()
export class PromotionsCatalogBooksConsumer {
  private readonly logger = new Logger(PromotionsCatalogBooksConsumer.name);

  constructor(
    private readonly consumer: MessageConsumer,
    @Inject(PROMOTIONS_PORTS.REPOSITORY)
    private readonly repository: PromotionsRepository,
  ) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: [...BOOK_SNAPSHOT_EVENTS],
    queue: PROMOTIONS_CATALOG_BOOKS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(PROMOTIONS_CATALOG_BOOKS_QUEUE),
  })
  handle(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    return this.consumer.consume({
      logger: this.logger,
      queue: PROMOTIONS_CATALOG_BOOKS_QUEUE,
      message: msg,
      schema: bookSnapshotEventSchema,
      payload,
      handler: (snapshot) => this.repository.applyBookSnapshot(snapshot),
    });
  }
}
