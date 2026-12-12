import type {
  Availability,
  BookSnapshotEvent,
  BookStock,
  MovementType,
  Page,
  Pagination,
  StockLowPayload,
  StockMovement,
  Warehouse,
} from '@bookstore/contracts';

export interface NewMovement {
  bookId: string;
  warehouseCode: string;
  type: MovementType;
  /** Con signo: positivo entra, negativo sale. */
  delta: number;
  reason: string | null;
  actorId: string;
  correlationId: string | null;
}

export type MovementOutcome =
  | {
      kind: 'recorded';
      movement: StockMovement;
      /** Disponible total del libro antes del movimiento (para detectar el cruce del umbral). */
      availableBefore: number;
      stock: BookStock;
    }
  | { kind: 'book-not-found' }
  | { kind: 'warehouse-not-found' }
  | { kind: 'insufficient-stock'; available: number };

/**
 * - applied: se guardó la nueva foto del libro.
 * - stale: llegó una versión más vieja que la guardada (mensajes desordenados).
 * - duplicate: este mensaje ya se había procesado (RabbitMQ lo entregó otra vez).
 */
export type SnapshotOutcome = 'applied' | 'stale' | 'duplicate';

export interface InboxEntry {
  messageId: string;
  consumer: string;
}

export interface InventoryRepository {
  /** En una sola transacción: marca el mensaje como procesado y guarda la foto si es más nueva. */
  applyBookSnapshot(
    snapshot: BookSnapshotEvent,
    inbox: InboxEntry,
  ): Promise<SnapshotOutcome>;
  /** Atómico: el stock nunca queda por debajo de lo reservado (ni negativo). */
  recordMovement(movement: NewMovement): Promise<MovementOutcome>;
  getBookStock(bookId: string): Promise<BookStock | null>;
  listMovements(
    bookId: string,
    pagination: Pagination,
  ): Promise<Omit<Page<StockMovement>, 'page' | 'pageSize'>>;
  availability(bookIds: readonly string[]): Promise<Availability[]>;
  listWarehouses(): Promise<Warehouse[]>;
}

export interface InventoryEventsPublisher {
  stockLow(payload: StockLowPayload, correlationId?: string): Promise<void>;
}

export const INVENTORY_PORTS = {
  REPOSITORY: Symbol('InventoryRepository'),
  EVENTS: Symbol('InventoryEventsPublisher'),
} as const;
