import type {
  Availability,
  BookSnapshotEvent,
  BookStock,
  MessageTrace,
  MovementType,
  Page,
  Pagination,
  ReserveStockCommand,
  StockMovement,
  StockReservationFailedPayload,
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

/** Disponible de un libro antes y después de un cambio (para la alerta de stock bajo). */
export interface StockChange {
  availableBefore: number;
  stock: BookStock;
}

export type ReserveOutcome =
  | { kind: 'reserved'; expiresAt: Date; changes: StockChange[] }
  | {
      kind: 'failed';
      unavailable: StockReservationFailedPayload['unavailable'];
    }
  | { kind: 'duplicate' };

/**
 * - done: se aplicó.
 * - duplicate: el mensaje o la operación ya se habían aplicado.
 * - not-found: no hay reserva para ese pedido.
 * - not-reserved: la reserva no está en el estado de partida (ej. se liberó y luego llega un commit).
 */
export type ReservationOutcome =
  'done' | 'duplicate' | 'not-found' | 'not-reserved';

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

/** Reservas de stock de la saga de checkout. */
export interface ReservationsRepository {
  /**
   * Aparta unidades para un pedido, repartiéndolas entre bodegas. O se
   * reserva todo el pedido o nada (si falta un libro, no se aparta ninguno).
   */
  reserve(
    command: ReserveStockCommand,
    inbox: InboxEntry,
    expiresAt: Date,
  ): Promise<ReserveOutcome>;
  /** La reserva se vuelve venta: baja on_hand y reserved, y deja un SALE en el kardex. */
  commit(
    orderId: string,
    inbox: InboxEntry,
    correlationId: string | null,
  ): Promise<ReservationOutcome>;
  /** Compensación: devuelve las unidades apartadas. */
  release(orderId: string, inbox: InboxEntry): Promise<ReservationOutcome>;
  /** Pedido vendido y cancelado: las unidades vuelven a bodega y queda un RETURN en el kardex. */
  restock(
    orderId: string,
    inbox: InboxEntry,
    correlationId: string | null,
  ): Promise<ReservationOutcome>;
}

export interface InventoryEventsPublisher {
  publish(event: string, payload: object, trace: MessageTrace): Promise<void>;
}

export const INVENTORY_PORTS = {
  REPOSITORY: Symbol('InventoryRepository'),
  RESERVATIONS: Symbol('ReservationsRepository'),
  EVENTS: Symbol('InventoryEventsPublisher'),
  /** () => Date: permite fijar la hora en los tests. */
  CLOCK: Symbol('Clock'),
} as const;
