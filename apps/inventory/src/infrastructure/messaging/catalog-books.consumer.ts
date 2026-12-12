import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  BOOK_SNAPSHOT_EVENTS,
  EXCHANGES,
  bookSnapshotEventSchema,
} from '@bookstore/contracts';
import {
  quorumQueueWithDeadLetter,
  readMessageMetadata,
} from '@bookstore/messaging';
import {
  CATALOG_BOOKS_CONSUMER,
  InventoryService,
} from '../../domain/inventory.service.js';

export const CATALOG_BOOKS_QUEUE = CATALOG_BOOKS_CONSUMER;

/**
 * Escucha los cambios de libros que anuncia catalog (book.created, updated,
 * deactivated, reactivated) en una sola cola con varios bindings.
 *
 * Qué hace con cada resultado:
 * - mensaje inválido → Nack sin requeue → DLQ (reintentarlo no lo arregla).
 * - error inesperado (ej. la BD no responde) → Nack con requeue: se vuelve a
 *   intentar; si falla 5 veces, la cola quorum lo manda a la DLQ.
 * - duplicado o versión vieja → ack: no hay nada que hacer.
 */
@Injectable()
export class CatalogBooksConsumer {
  private readonly logger = new Logger(CatalogBooksConsumer.name);

  constructor(private readonly inventory: InventoryService) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: [...BOOK_SNAPSHOT_EVENTS],
    queue: CATALOG_BOOKS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(CATALOG_BOOKS_QUEUE),
  })
  async handle(
    payload: unknown,
    amqpMsg: ConsumeMessage,
  ): Promise<Nack | undefined> {
    const event = amqpMsg.fields.routingKey;
    const parsed = bookSnapshotEventSchema.safeParse(payload);
    let messageId: string;
    let correlationId: string;
    try {
      ({ messageId, correlationId } = readMessageMetadata(amqpMsg));
    } catch {
      this.logger.warn({ msg: 'Evento sin metadatos válidos → DLQ', event });
      return new Nack(false);
    }
    if (!parsed.success) {
      this.logger.warn({ msg: 'Evento inválido → DLQ', event, messageId });
      return new Nack(false);
    }

    try {
      const outcome = await this.inventory.onBookSnapshot(
        parsed.data,
        messageId,
      );
      this.logger.log({
        msg: 'Libro sincronizado desde catalog',
        event,
        outcome,
        bookId: parsed.data.bookId,
        version: parsed.data.version,
        messageId,
        correlationId,
        redelivered: amqpMsg.fields.redelivered,
      });
      return undefined;
    } catch (error: unknown) {
      this.logger.error({
        msg: 'Error procesando evento; se reintentará',
        event,
        messageId,
        correlationId,
        err: error,
      });
      return new Nack(true);
    }
  }
}
