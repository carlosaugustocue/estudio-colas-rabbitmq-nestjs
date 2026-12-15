import { Inject, Injectable } from '@nestjs/common';
import {
  BOOK_EVENTS,
  CURRENCY,
  rpcFail,
  rpcOk,
  type Actor,
  type Book,
  type BookChanges,
  type CreateBookRequest,
  type GetBookRequest,
  type Page,
  type RpcResult,
  type SearchBooksRequest,
  type SetBookStatusRequest,
  type UpdateBookRequest,
} from '@bookstore/contracts';
import { UNIT_OF_WORK, type UnitOfWork } from '@bookstore/common';
import {
  CATALOG_PORTS,
  IsbnTakenError,
  type BookRecord,
  type BookUpdate,
  type BooksRepository,
  type CatalogEventsPublisher,
  type CoverStore,
} from './ports.js';

const ADMIN_ONLY = 'Solo un administrador puede modificar el catálogo';
const BOOK_NOT_FOUND = 'Libro no encontrado';

export function toBook(record: BookRecord, covers: CoverStore | null): Book {
  return {
    id: record.id,
    isbn: record.isbn,
    title: record.title,
    authors: record.authors,
    publisher: record.publisher,
    categories: record.categories,
    description: record.description,
    priceCents: record.priceCents,
    currency: CURRENCY,
    publishedYear: record.publishedYear,
    cover: record.coverKey && covers ? covers.urls(record.coverKey) : null,
    active: record.active,
    version: record.version,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/** Solo los campos cuyo valor de verdad cambia (compara arrays por contenido). */
export function effectiveChanges(
  current: BookRecord,
  changes: BookChanges,
): BookChanges {
  const entries = Object.entries(changes).filter(
    ([key, value]) =>
      JSON.stringify(current[key as keyof BookRecord]) !==
      JSON.stringify(value),
  );
  return Object.fromEntries(entries) as BookChanges;
}

const isAdmin = (actor: Actor): boolean => actor.role === 'ADMIN';

const versionConflict = (current: BookRecord) =>
  rpcFail<Book>(
    'CONFLICT',
    `El libro cambió mientras lo editabas (versión actual ${current.version}); vuelve a cargarlo`,
  );

/**
 * Reglas del catálogo. Cada cambio guardado se anuncia con un evento: el
 * catálogo no sabe quién lo escucha (hoy inventory; mañana promociones…).
 * El cambio y su evento van en la misma unidad de trabajo (outbox): o se
 * guardan los dos, o ninguno.
 */
@Injectable()
export class CatalogService {
  constructor(
    @Inject(CATALOG_PORTS.BOOKS) private readonly books: BooksRepository,
    @Inject(CATALOG_PORTS.EVENTS)
    private readonly events: CatalogEventsPublisher,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CATALOG_PORTS.COVER_STORE)
    private readonly covers: CoverStore | null,
  ) {}

  private view(record: BookRecord): Book {
    return toBook(record, this.covers);
  }

  async create(
    req: CreateBookRequest,
    correlationId?: string,
  ): Promise<RpcResult<Book>> {
    if (!isAdmin(req.actor)) {
      return rpcFail('FORBIDDEN', ADMIN_ONLY);
    }
    let record: BookRecord;
    try {
      // El ISBN repetido aborta la transacción: el error sale de run() (rollback)
      // y se convierte en CONFLICT fuera de ella.
      record = await this.unitOfWork.run(async () => {
        const created = await this.books.create(req.book);
        await this.events.bookChanged(
          BOOK_EVENTS.CREATED,
          created,
          [],
          correlationId,
        );
        return created;
      });
    } catch (error: unknown) {
      if (error instanceof IsbnTakenError) {
        return rpcFail('CONFLICT', error.message);
      }
      throw error;
    }
    return rpcOk(this.view(record));
  }

  async update(
    req: UpdateBookRequest,
    correlationId?: string,
  ): Promise<RpcResult<Book>> {
    if (!isAdmin(req.actor)) {
      return rpcFail('FORBIDDEN', ADMIN_ONLY);
    }
    const current = await this.books.findById(req.bookId);
    if (!current) {
      return rpcFail('NOT_FOUND', BOOK_NOT_FOUND);
    }
    if (current.version !== req.version) {
      return versionConflict(current);
    }
    const changes = effectiveChanges(current, req.changes);
    const changedFields = Object.keys(changes);
    if (changedFields.length === 0) {
      return rpcOk(this.view(current));
    }

    const updated = await this.unitOfWork.run(async () => {
      const saved = await this.save(current, req.version, changes);
      if (!saved) {
        return null;
      }
      await this.events.bookChanged(
        BOOK_EVENTS.UPDATED,
        saved,
        changedFields,
        correlationId,
      );
      if (changes.priceCents !== undefined) {
        await this.events.priceChanged(
          saved,
          current.priceCents,
          correlationId,
        );
      }
      return saved;
    });
    if (!updated) {
      return versionConflict(current);
    }
    return rpcOk(this.view(updated));
  }

  async setStatus(
    req: SetBookStatusRequest,
    correlationId?: string,
  ): Promise<RpcResult<Book>> {
    if (!isAdmin(req.actor)) {
      return rpcFail('FORBIDDEN', ADMIN_ONLY);
    }
    const current = await this.books.findById(req.bookId);
    if (!current) {
      return rpcFail('NOT_FOUND', BOOK_NOT_FOUND);
    }
    // Idempotente: pedir lo que ya está no cambia nada ni publica eventos.
    if (current.active === req.active) {
      return rpcOk(this.view(current));
    }
    if (current.version !== req.version) {
      return versionConflict(current);
    }

    const updated = await this.unitOfWork.run(async () => {
      const saved = await this.save(current, req.version, {
        active: req.active,
      });
      if (!saved) {
        return null;
      }
      await this.events.bookChanged(
        req.active ? BOOK_EVENTS.REACTIVATED : BOOK_EVENTS.DEACTIVATED,
        saved,
        ['active'],
        correlationId,
      );
      return saved;
    });
    if (!updated) {
      return versionConflict(current);
    }
    return rpcOk(this.view(updated));
  }

  async get(req: GetBookRequest): Promise<RpcResult<Book>> {
    const record = await this.books.findById(req.bookId);
    if (!record || (!record.active && !req.includeInactive)) {
      return rpcFail('NOT_FOUND', BOOK_NOT_FOUND);
    }
    return rpcOk(this.view(record));
  }

  async search(req: SearchBooksRequest): Promise<RpcResult<Page<Book>>> {
    const { items, total } = await this.books.search(req);
    return rpcOk({
      items: items.map((item) => this.view(item)),
      total,
      page: req.page,
      pageSize: req.pageSize,
    });
  }

  private save(
    current: BookRecord,
    expectedVersion: number,
    update: BookUpdate,
  ): Promise<BookRecord | null> {
    return this.books.updateIfVersion(current.id, expectedVersion, update);
  }
}
