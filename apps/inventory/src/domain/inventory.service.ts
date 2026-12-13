import { Inject, Injectable } from '@nestjs/common';
import {
  rpcFail,
  rpcOk,
  type Actor,
  type Availability,
  type BookSnapshotEvent,
  type BookStock,
  type GetAvailabilityRequest,
  type GetStockRequest,
  type ListMovementsRequest,
  type ListWarehousesRequest,
  type Movement,
  type Page,
  type RecordMovementRequest,
  type RecordedMovement,
  type RpcResult,
  type StockMovement,
  type Warehouse,
} from '@bookstore/contracts';
import { UNIT_OF_WORK, type UnitOfWork } from '@bookstore/common';
import {
  INVENTORY_PORTS,
  type InventoryEventsPublisher,
  type InventoryRepository,
  type SnapshotOutcome,
} from './ports.js';
import { publishLowStockAlerts } from './stock-alerts.js';

/** Nombre del consumidor en la tabla inbox (un mismo mensaje lo pueden procesar varios). */
export const CATALOG_BOOKS_CONSUMER = 'inventory.catalog-books';

const STAFF_ONLY = 'Solo el personal de bodega o un administrador';

const isStaff = (actor: Actor): boolean =>
  actor.role === 'WAREHOUSE' || actor.role === 'ADMIN';

/** RECEIPT suma; WRITE_OFF resta; ADJUSTMENT ya trae su signo. */
export function signedQuantity(movement: Movement): number {
  return movement.type === 'WRITE_OFF' ? -movement.quantity : movement.quantity;
}

@Injectable()
export class InventoryService {
  constructor(
    @Inject(INVENTORY_PORTS.REPOSITORY)
    private readonly repository: InventoryRepository,
    @Inject(INVENTORY_PORTS.EVENTS)
    private readonly events: InventoryEventsPublisher,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  /** Llega un evento book.* de catalog: inventory actualiza su copia local del libro. */
  onBookSnapshot(
    snapshot: BookSnapshotEvent,
    messageId: string,
  ): Promise<SnapshotOutcome> {
    return this.repository.applyBookSnapshot(snapshot, {
      messageId,
      consumer: CATALOG_BOOKS_CONSUMER,
    });
  }

  async recordMovement(
    req: RecordMovementRequest,
    correlationId?: string,
  ): Promise<RpcResult<RecordedMovement>> {
    if (!isStaff(req.actor)) {
      return rpcFail('FORBIDDEN', STAFF_ONLY);
    }
    // El movimiento y su alerta de stock bajo (si la hay) van juntos.
    const outcome = await this.unitOfWork.run(async () => {
      const result = await this.repository.recordMovement({
        bookId: req.bookId,
        warehouseCode: req.warehouseCode,
        type: req.movement.type,
        delta: signedQuantity(req.movement),
        reason: req.movement.reason ?? null,
        actorId: req.actor.id,
        correlationId: correlationId ?? null,
      });
      if (result.kind === 'recorded') {
        await publishLowStockAlerts(
          this.events,
          [{ availableBefore: result.availableBefore, stock: result.stock }],
          { correlationId },
        );
      }
      return result;
    });

    switch (outcome.kind) {
      case 'book-not-found':
        return rpcFail(
          'NOT_FOUND',
          'El libro no está registrado en inventario (si se acaba de crear, el evento puede tardar un instante)',
        );
      case 'warehouse-not-found':
        return rpcFail('NOT_FOUND', 'Bodega no encontrada');
      case 'insufficient-stock':
        return rpcFail(
          'INSUFFICIENT_STOCK',
          `Stock insuficiente: hay ${outcome.available} unidades disponibles en esa bodega`,
        );
      case 'recorded':
        return rpcOk({ movement: outcome.movement, stock: outcome.stock });
    }
  }

  async getStock(req: GetStockRequest): Promise<RpcResult<BookStock>> {
    if (!isStaff(req.actor)) {
      return rpcFail('FORBIDDEN', STAFF_ONLY);
    }
    const stock = await this.repository.getBookStock(req.bookId);
    return stock
      ? rpcOk(stock)
      : rpcFail('NOT_FOUND', 'El libro no está registrado en inventario');
  }

  async listMovements(
    req: ListMovementsRequest,
  ): Promise<RpcResult<Page<StockMovement>>> {
    if (!isStaff(req.actor)) {
      return rpcFail('FORBIDDEN', STAFF_ONLY);
    }
    const { items, total } = await this.repository.listMovements(
      req.bookId,
      req,
    );
    return rpcOk({ items, total, page: req.page, pageSize: req.pageSize });
  }

  /** Pública: la usa el gateway para mostrar si un libro tiene existencias. */
  async availability(
    req: GetAvailabilityRequest,
  ): Promise<RpcResult<Availability[]>> {
    return rpcOk(await this.repository.availability(req.bookIds));
  }

  async listWarehouses(
    req: ListWarehousesRequest,
  ): Promise<RpcResult<Warehouse[]>> {
    if (!isStaff(req.actor)) {
      return rpcFail('FORBIDDEN', STAFF_ONLY);
    }
    return rpcOk(await this.repository.listWarehouses());
  }
}
