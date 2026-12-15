import { Inject, Injectable } from '@nestjs/common';
import {
  BOOK_EVENTS,
  BOOK_EVENTS_SCHEMA_VERSION,
  EXCHANGES,
  type BookPriceChangedPayload,
  type BookSnapshotEvent,
} from '@bookstore/contracts';
import { OutboxPublisher } from '@bookstore/messaging';
import {
  CATALOG_PORTS,
  type BookRecord,
  type BookSnapshotEventName,
  type CatalogEventsPublisher,
  type CoverStore,
} from '../../domain/ports.js';

/**
 * Eventos de catalog hacia bookstore.events, por el outbox: se escriben en la
 * misma transacción que el cambio del libro y el relay los entrega a RabbitMQ.
 * La clave de orden es el libro: sus eventos salen en el orden en que ocurrieron.
 */
@Injectable()
export class RabbitCatalogEventsPublisher implements CatalogEventsPublisher {
  constructor(
    private readonly publisher: OutboxPublisher,
    @Inject(CATALOG_PORTS.COVER_STORE)
    private readonly covers: CoverStore | null,
  ) {}

  async bookChanged(
    event: BookSnapshotEventName,
    book: BookRecord,
    changedFields: string[],
    correlationId?: string,
  ): Promise<void> {
    const payload: BookSnapshotEvent = {
      bookId: book.id,
      isbn: book.isbn,
      title: book.title,
      priceCents: book.priceCents,
      categories: book.categories,
      active: book.active,
      version: book.version,
      coverThumbUrl:
        book.coverKey && this.covers
          ? this.covers.urls(book.coverKey).thumbUrl
          : null,
      changedFields,
    };
    await this.publisher.publish(
      EXCHANGES.EVENTS,
      event,
      payload,
      { schemaVersion: BOOK_EVENTS_SCHEMA_VERSION, correlationId },
      { key: book.id },
    );
  }

  async priceChanged(
    book: BookRecord,
    previousPriceCents: number,
    correlationId?: string,
  ): Promise<void> {
    const payload: BookPriceChangedPayload = {
      bookId: book.id,
      version: book.version,
      previousPriceCents,
      newPriceCents: book.priceCents,
    };
    await this.publisher.publish(
      EXCHANGES.EVENTS,
      BOOK_EVENTS.PRICE_CHANGED,
      payload,
      { schemaVersion: BOOK_EVENTS_SCHEMA_VERSION, correlationId },
      { key: book.id },
    );
  }
}
