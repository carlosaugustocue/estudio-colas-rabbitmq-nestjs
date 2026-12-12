import type { BookChanges, NewBook, Pagination } from '@bookstore/contracts';

export interface BookRecord {
  id: string;
  isbn: string;
  title: string;
  authors: string[];
  publisher: string | null;
  categories: string[];
  description: string | null;
  priceCents: number;
  publishedYear: number | null;
  active: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Lo que se puede cambiar en una actualización (incluye el estado activo). */
export type BookUpdate = BookChanges & { active?: boolean };

export class IsbnTakenError extends Error {
  constructor() {
    super('Ya existe un libro con ese ISBN');
    this.name = 'IsbnTakenError';
  }
}

export interface BookSearchCriteria extends Pagination {
  q?: string;
  category?: string;
  includeInactive: boolean;
}

export interface BooksRepository {
  /** Lanza IsbnTakenError si el ISBN ya existe (índice único: también ante carreras). */
  create(book: NewBook): Promise<BookRecord>;
  findById(id: string): Promise<BookRecord | null>;
  /**
   * Bloqueo optimista: aplica los cambios y sube la versión solo si la
   * versión guardada sigue siendo `expectedVersion`. Si otro la cambió
   * antes, no toca nada y devuelve null.
   */
  updateIfVersion(
    id: string,
    expectedVersion: number,
    update: BookUpdate,
  ): Promise<BookRecord | null>;
  search(
    criteria: BookSearchCriteria,
  ): Promise<{ items: BookRecord[]; total: number }>;
}

export type BookSnapshotEventName =
  'book.created' | 'book.updated' | 'book.deactivated' | 'book.reactivated';

export interface CatalogEventsPublisher {
  bookChanged(
    event: BookSnapshotEventName,
    book: BookRecord,
    changedFields: string[],
    correlationId?: string,
  ): Promise<void>;
  priceChanged(
    book: BookRecord,
    previousPriceCents: number,
    correlationId?: string,
  ): Promise<void>;
}

export const CATALOG_PORTS = {
  BOOKS: Symbol('BooksRepository'),
  EVENTS: Symbol('CatalogEventsPublisher'),
} as const;
