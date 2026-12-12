import {
  STOCK_EVENTS,
  type MessageTrace,
  type StockLowPayload,
} from '@bookstore/contracts';
import type { InventoryEventsPublisher, StockChange } from './ports.js';

/** Solo se alerta al cruzar el umbral hacia abajo, no en cada movimiento por debajo. */
export function crossedLowThreshold(
  before: number,
  after: number,
  threshold: number,
): boolean {
  return before > threshold && after <= threshold;
}

/** Alertas a publicar tras un cambio de stock (ventas o movimientos de bodega). */
export function lowStockAlerts(
  changes: readonly StockChange[],
): StockLowPayload[] {
  return changes
    .filter(
      ({ availableBefore, stock }) =>
        stock.sellable &&
        crossedLowThreshold(
          availableBefore,
          stock.totalAvailable,
          stock.lowStockThreshold,
        ),
    )
    .map(({ stock }) => ({
      bookId: stock.bookId,
      isbn: stock.isbn,
      title: stock.title,
      available: stock.totalAvailable,
      threshold: stock.lowStockThreshold,
    }));
}

export async function publishLowStockAlerts(
  events: InventoryEventsPublisher,
  changes: readonly StockChange[],
  trace: MessageTrace,
): Promise<void> {
  for (const alert of lowStockAlerts(changes)) {
    await events.publish(STOCK_EVENTS.LOW, alert, trace);
  }
}
