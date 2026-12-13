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
import { ORDERS_PORTS, type OrdersRepository } from '../../domain/ports.js';

export const ORDERS_CATALOG_BOOKS_QUEUE = 'orders.catalog-books';

/**
 * Los mismos eventos book.* que escucha inventory, en otra cola: el topic
 * exchange entrega una copia a cada cola enlazada (fan-out). Catalog no sabe
 * que orders existe. Aquí basta la versión para ser idempotente.
 */
@Injectable()
export class OrdersCatalogBooksConsumer {
  private readonly logger = new Logger(OrdersCatalogBooksConsumer.name);

  constructor(
    private readonly consumer: MessageConsumer,
    @Inject(ORDERS_PORTS.REPOSITORY) private readonly orders: OrdersRepository,
  ) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: [...BOOK_SNAPSHOT_EVENTS],
    queue: ORDERS_CATALOG_BOOKS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(ORDERS_CATALOG_BOOKS_QUEUE),
  })
  handle(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    return this.consumer.consume({
      logger: this.logger,
      queue: ORDERS_CATALOG_BOOKS_QUEUE,
      message: msg,
      schema: bookSnapshotEventSchema,
      payload,
      handler: (snapshot) => this.orders.applyBookSnapshot(snapshot),
    });
  }
}
