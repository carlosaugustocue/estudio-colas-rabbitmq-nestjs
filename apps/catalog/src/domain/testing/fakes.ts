import { randomUUID } from 'node:crypto';
import type { NewBook } from '@bookstore/contracts';
import {
  IsbnTakenError,
  type BookRecord,
  type BookSearchCriteria,
  type BookSnapshotEventName,
  type BookUpdate,
  type BooksRepository,
  type CatalogEventsPublisher,
} from '../ports.js';

/** Implementaciones en memoria de los puertos, solo para tests. */
export class InMemoryBooks implements BooksRepository {
  readonly rows = new Map<string, BookRecord>();

  async create(book: NewBook): Promise<BookRecord> {
    if ([...this.rows.values()].some((b) => b.isbn === book.isbn)) {
      throw new IsbnTakenError();
    }
    const now = new Date('2026-01-01T00:00:00Z');
    const row: BookRecord = {
      ...book,
      id: randomUUID(),
      coverKey: null,
      active: true,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(row.id, row);
    return row;
  }

  async findById(id: string): Promise<BookRecord | null> {
    return this.rows.get(id) ?? null;
  }

  async updateIfVersion(
    id: string,
    expectedVersion: number,
    update: BookUpdate,
  ): Promise<BookRecord | null> {
    const row = this.rows.get(id);
    if (!row || row.version !== expectedVersion) {
      return null;
    }
    const next = { ...row, ...update, version: row.version + 1 };
    this.rows.set(id, next);
    return next;
  }

  async search(
    criteria: BookSearchCriteria,
  ): Promise<{ items: BookRecord[]; total: number }> {
    const matches = [...this.rows.values()].filter(
      (b) =>
        (criteria.includeInactive || b.active) &&
        (!criteria.category || b.categories.includes(criteria.category)) &&
        (!criteria.q ||
          b.title.toLowerCase().includes(criteria.q.toLowerCase())),
    );
    const start = (criteria.page - 1) * criteria.pageSize;
    return {
      items: matches.slice(start, start + criteria.pageSize),
      total: matches.length,
    };
  }
}

export interface RecordedEvent {
  name: string;
  bookId: string;
  version: number;
  details: unknown;
}

export class RecordingCatalogEvents implements CatalogEventsPublisher {
  readonly published: RecordedEvent[] = [];

  async bookChanged(
    event: BookSnapshotEventName,
    book: BookRecord,
    changedFields: string[],
  ): Promise<void> {
    this.published.push({
      name: event,
      bookId: book.id,
      version: book.version,
      details: changedFields,
    });
  }

  async priceChanged(
    book: BookRecord,
    previousPriceCents: number,
  ): Promise<void> {
    this.published.push({
      name: 'book.price-changed',
      bookId: book.id,
      version: book.version,
      details: { from: previousPriceCents, to: book.priceCents },
    });
  }

  names(): string[] {
    return this.published.map((e) => e.name);
  }
}
