import type {
  BookChanges,
  BookCover,
  NewBook,
  Pagination,
} from '@bookstore/contracts';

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
  /** Base de las claves de la portada en el almacenamiento (`covers/<libro>/<id>`). */
  coverKey: string | null;
  active: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Lo que se puede cambiar en una actualización (incluye el estado activo). */
export type BookUpdate = BookChanges & {
  active?: boolean;
  coverKey?: string | null;
};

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

/** La imagen no se pudo leer o no cumple las reglas; el mensaje es para el admin. */
export class InvalidImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidImageError';
  }
}

export interface ProcessedCover {
  thumb: Buffer;
  detail: Buffer;
}

/** Valida el original y lo convierte a WebP sin metadatos. Lanza InvalidImageError. */
export interface CoverImageProcessor {
  process(original: Buffer): Promise<ProcessedCover>;
}

export type UploadRead =
  | { status: 'missing' }
  | { status: 'too-large'; size: number }
  | { status: 'ok'; bytes: Buffer };

/** Almacenamiento de objetos (S3, MinIO, R2) visto desde catalog. */
export interface CoverStore {
  /** URL firmada para un `PUT` de exactamente ese tipo y tamaño. */
  signUpload(
    key: string,
    contentType: string,
    contentLength: number,
  ): Promise<{ url: string; headers: Record<string, string>; expiresAt: Date }>;
  /** Lee una subida sin traer a memoria más de `maxBytes`. */
  readUpload(key: string, maxBytes: number): Promise<UploadRead>;
  saveCover(baseKey: string, cover: ProcessedCover): Promise<void>;
  /** Borra las claves que existan; las que no, no son error. */
  delete(keys: string[]): Promise<void>;
  urls(baseKey: string): BookCover;
}

export const coverKeys = {
  upload: (bookId: string, uploadId: string) => `uploads/${bookId}/${uploadId}`,
  base: (bookId: string, uploadId: string) => `covers/${bookId}/${uploadId}`,
  thumb: (baseKey: string) => `${baseKey}-thumb.webp`,
  detail: (baseKey: string) => `${baseKey}-detail.webp`,
  files: (baseKey: string) => [
    coverKeys.thumb(baseKey),
    coverKeys.detail(baseKey),
  ],
} as const;

export const CATALOG_PORTS = {
  BOOKS: Symbol('BooksRepository'),
  EVENTS: Symbol('CatalogEventsPublisher'),
  /** CoverStore, o null si el almacenamiento no está configurado. */
  COVER_STORE: Symbol('CoverStore'),
  COVER_PROCESSOR: Symbol('CoverImageProcessor'),
} as const;
