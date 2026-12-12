import { Injectable } from '@nestjs/common';
import {
  BOOK_EVENTS,
  BOOK_EVENTS_SCHEMA_VERSION,
  EXCHANGES,
  type BookPriceChangedPayload,
  type BookSnapshotEvent,
} from '@bookstore/contracts';
import { EventPublisher } from '@bookstore/messaging';
import type {
  BookRecord,
  BookSnapshotEventName,
  CatalogEventsPublisher,
} from '../../domain/ports.js';

/**
 * Publica los eventos de catalog en bookstore.events. Se publica después de
 * guardar en la BD: si RabbitMQ falla justo entre medio, el evento se pierde
 * (el patrón Outbox de la fase 7 cierra ese hueco).
 */
@Injectable()
export class RabbitCatalogEventsPublisher implements CatalogEventsPublisher {
  constructor(private readonly publisher: EventPublisher) {}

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
      changedFields,
    };
    await this.publisher.publish(EXCHANGES.EVENTS, event, payload, {
      schemaVersion: BOOK_EVENTS_SCHEMA_VERSION,
      correlationId,
    });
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
    );
  }
}
