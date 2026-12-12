import { randomUUID } from 'node:crypto';
import type {
  Availability,
  BookSnapshotEvent,
  BookStock,
  MessageTrace,
  Pagination,
  StockLowPayload,
  StockMovement,
  Warehouse,
} from '@bookstore/contracts';
import type {
  InboxEntry,
  InventoryEventsPublisher,
  InventoryRepository,
  MovementOutcome,
  NewMovement,
  SnapshotOutcome,
} from '../ports.js';

interface FakeBook {
  bookId: string;
  isbn: string;
  title: string;
  sellable: boolean;
  catalogVersion: number;
  lowStockThreshold: number;
}

/** Repositorio en memoria con las mismas reglas que el de Postgres, solo para tests. */
export class InMemoryInventory implements InventoryRepository {
  readonly warehouses: Warehouse[] = [
    { code: 'BOG-01', name: 'Bodega Bogotá' },
    { code: 'MED-01', name: 'Bodega Medellín' },
  ];
  readonly books = new Map<string, FakeBook>();
  /** clave `${bookId}|${warehouseCode}` → unidades en bodega */
  readonly onHand = new Map<string, number>();
  readonly movements: StockMovement[] = [];
  readonly inbox = new Set<string>();

  async applyBookSnapshot(
    snapshot: BookSnapshotEvent,
    entry: InboxEntry,
  ): Promise<SnapshotOutcome> {
    const key = `${entry.consumer}|${entry.messageId}`;
    if (this.inbox.has(key)) return 'duplicate';
    this.inbox.add(key);

    const current = this.books.get(snapshot.bookId);
    if (current && current.catalogVersion >= snapshot.version) return 'stale';
    this.books.set(snapshot.bookId, {
      bookId: snapshot.bookId,
      isbn: snapshot.isbn,
      title: snapshot.title,
      sellable: snapshot.active,
      catalogVersion: snapshot.version,
      lowStockThreshold: current?.lowStockThreshold ?? 3,
    });
    return 'applied';
  }

  async recordMovement(m: NewMovement): Promise<MovementOutcome> {
    if (!this.warehouses.some((w) => w.code === m.warehouseCode)) {
      return { kind: 'warehouse-not-found' };
    }
    const book = this.books.get(m.bookId);
    if (!book) return { kind: 'book-not-found' };

    const key = `${m.bookId}|${m.warehouseCode}`;
    const current = this.onHand.get(key) ?? 0;
    if (current + m.delta < 0) {
      return { kind: 'insufficient-stock', available: current };
    }
    const availableBefore = this.total(m.bookId);
    this.onHand.set(key, current + m.delta);
    const movement: StockMovement = {
      id: randomUUID(),
      warehouseCode: m.warehouseCode,
      type: m.type,
      quantity: m.delta,
      balanceAfter: current + m.delta,
      reason: m.reason,
      actorId: m.actorId,
      correlationId: m.correlationId,
      createdAt: new Date().toISOString(),
    };
    this.movements.push(movement);
    return {
      kind: 'recorded',
      movement,
      availableBefore,
      stock: this.stockOf(book),
    };
  }

  async getBookStock(bookId: string): Promise<BookStock | null> {
    const book = this.books.get(bookId);
    return book ? this.stockOf(book) : null;
  }

  async listMovements(
    _bookId: string,
    pagination: Pagination,
  ): Promise<{ items: StockMovement[]; total: number }> {
    const start = (pagination.page - 1) * pagination.pageSize;
    return {
      items: this.movements.slice(start, start + pagination.pageSize),
      total: this.movements.length,
    };
  }

  async availability(bookIds: readonly string[]): Promise<Availability[]> {
    return bookIds
      .map((id) => this.books.get(id))
      .filter((b): b is FakeBook => b !== undefined)
      .map((b) => {
        const available = this.total(b.bookId);
        return {
          bookId: b.bookId,
          available,
          inStock: b.sellable && available > 0,
        };
      });
  }

  async listWarehouses(): Promise<Warehouse[]> {
    return this.warehouses;
  }

  private total(bookId: string): number {
    return this.warehouses.reduce(
      (sum, w) => sum + (this.onHand.get(`${bookId}|${w.code}`) ?? 0),
      0,
    );
  }

  private stockOf(book: FakeBook): BookStock {
    const warehouses = this.warehouses.map((w) => {
      const onHand = this.onHand.get(`${book.bookId}|${w.code}`) ?? 0;
      return {
        warehouseCode: w.code,
        warehouseName: w.name,
        onHand,
        reserved: 0,
        available: onHand,
      };
    });
    return {
      bookId: book.bookId,
      isbn: book.isbn,
      title: book.title,
      sellable: book.sellable,
      lowStockThreshold: book.lowStockThreshold,
      totalAvailable: this.total(book.bookId),
      warehouses,
    };
  }
}

export class RecordingInventoryEvents implements InventoryEventsPublisher {
  readonly published: {
    event: string;
    payload: object;
    trace: MessageTrace;
  }[] = [];

  async publish(
    event: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void> {
    this.published.push({ event, payload, trace });
  }

  get lowStock(): StockLowPayload[] {
    return this.published
      .filter((p) => p.event === 'stock.low')
      .map((p) => p.payload as StockLowPayload);
  }

  names(): string[] {
    return this.published.map((p) => p.event);
  }
}
