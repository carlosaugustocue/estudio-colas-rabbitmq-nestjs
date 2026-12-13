import { passthroughUnitOfWork } from '@bookstore/common';
import { randomUUID } from 'node:crypto';
import type { BookStock, MessageMetadata } from '@bookstore/contracts';
import {
  allocate,
  normalizeLines,
} from '../infrastructure/database/drizzle-reservations.repository.js';
import type {
  ReservationOutcome,
  ReservationsRepository,
  ReserveOutcome,
} from './ports.js';
import {
  RESERVATION_TTL_MS,
  ReservationsService,
} from './reservations.service.js';
import { RecordingInventoryEvents } from './testing/fakes.js';

const NOW = new Date('2026-06-01T10:00:00.000Z');
const orderId = randomUUID();
const bookId = randomUUID();

const meta: MessageMetadata = {
  messageId: 'cmd-1',
  correlationId: 'pedido-123',
  producer: 'orders',
  occurredAt: NOW.toISOString(),
  schemaVersion: 1,
};

const stock = (totalAvailable: number): BookStock => ({
  bookId,
  isbn: '9780307474728',
  title: 'Cien años de soledad',
  sellable: true,
  lowStockThreshold: 3,
  totalAvailable,
  warehouses: [],
});

/** Repositorio que devuelve lo que el test le indique y recuerda cómo lo llamaron. */
class StubReservations implements ReservationsRepository {
  reserveResult: ReserveOutcome = { kind: 'duplicate' };
  settleResult: ReservationOutcome = 'done';
  readonly calls: { op: string; args: unknown[] }[] = [];

  async reserve(...args: unknown[]): Promise<ReserveOutcome> {
    this.calls.push({ op: 'reserve', args });
    return this.reserveResult;
  }
  async commit(...args: unknown[]): Promise<ReservationOutcome> {
    this.calls.push({ op: 'commit', args });
    return this.settleResult;
  }
  async release(...args: unknown[]): Promise<ReservationOutcome> {
    this.calls.push({ op: 'release', args });
    return this.settleResult;
  }
  async restock(...args: unknown[]): Promise<ReservationOutcome> {
    this.calls.push({ op: 'restock', args });
    return this.settleResult;
  }
}

function setup() {
  const repository = new StubReservations();
  const events = new RecordingInventoryEvents();
  const service = new ReservationsService(
    repository,
    events,
    () => NOW,
    passthroughUnitOfWork,
  );
  return { service, repository, events };
}

const reserveCommand = { orderId, items: [{ bookId, quantity: 2 }] };

describe('ReservationsService.reserve', () => {
  it('reserva por 15 minutos y responde stock.reserved con la misma cadena de trazado', async () => {
    const s = setup();
    const expiresAt = new Date(NOW.getTime() + RESERVATION_TTL_MS);
    s.repository.reserveResult = {
      kind: 'reserved',
      expiresAt,
      changes: [{ availableBefore: 10, stock: stock(8) }],
    };

    expect(await s.service.reserve(reserveCommand, meta)).toBe('reserved');
    expect(s.repository.calls[0].args[2]).toEqual(expiresAt);
    expect(s.events.published).toEqual([
      {
        event: 'stock.reserved',
        payload: { orderId, expiresAt: expiresAt.toISOString() },
        trace: { correlationId: 'pedido-123', causationId: 'cmd-1' },
      },
    ]);
  });

  it('si la reserva cruza el umbral, además publica stock.low', async () => {
    const s = setup();
    s.repository.reserveResult = {
      kind: 'reserved',
      expiresAt: NOW,
      changes: [{ availableBefore: 5, stock: stock(2) }],
    };
    await s.service.reserve(reserveCommand, meta);
    expect(s.events.names()).toEqual(['stock.reserved', 'stock.low']);
  });

  it('sin stock responde stock.reservation-failed con lo que falta', async () => {
    const s = setup();
    const unavailable = [{ bookId, requested: 2, available: 1 }];
    s.repository.reserveResult = { kind: 'failed', unavailable };

    expect(await s.service.reserve(reserveCommand, meta)).toBe('failed');
    expect(s.events.published[0]).toMatchObject({
      event: 'stock.reservation-failed',
      payload: { orderId, unavailable },
    });
  });

  it('un comando repetido no publica nada', async () => {
    const s = setup();
    s.repository.reserveResult = { kind: 'duplicate' };
    expect(await s.service.reserve(reserveCommand, meta)).toBe('duplicate');
    expect(s.events.published).toHaveLength(0);
  });
});

describe('ReservationsService.commit / release', () => {
  it('commit aplicado → stock.committed', async () => {
    const s = setup();
    expect(await s.service.commit({ orderId }, meta)).toBe('done');
    expect(s.events.names()).toEqual(['stock.committed']);
    expect(s.repository.calls[0].args[2]).toBe('pedido-123');
  });

  it('release aplicado → stock.released', async () => {
    const s = setup();
    await s.service.release({ orderId, reason: 'Pago rechazado' }, meta);
    expect(s.events.names()).toEqual(['stock.released']);
  });

  it('restock aplicado (pedido pagado y cancelado) → stock.restocked, con el correlationId para el kardex', async () => {
    const s = setup();
    expect(
      await s.service.restock(
        { orderId, reason: 'Cancelado por el cliente' },
        meta,
      ),
    ).toBe('done');
    expect(s.events.names()).toEqual(['stock.restocked']);
    expect(s.repository.calls[0]).toMatchObject({
      op: 'restock',
      args: [orderId, expect.anything(), 'pedido-123'],
    });
  });

  it.each<ReservationOutcome>(['duplicate', 'not-found', 'not-reserved'])(
    'resultado %s → no se publica nada',
    async (outcome) => {
      const s = setup();
      s.repository.settleResult = outcome;
      expect(await s.service.commit({ orderId }, meta)).toBe(outcome);
      expect(s.events.published).toHaveLength(0);
    },
  );
});

describe('reparto entre bodegas', () => {
  it('normalizeLines suma líneas repetidas y las ordena (orden fijo de bloqueo)', () => {
    expect(
      normalizeLines([
        { bookId: 'b', quantity: 1 },
        { bookId: 'a', quantity: 2 },
        { bookId: 'b', quantity: 3 },
      ]),
    ).toEqual([
      { bookId: 'a', quantity: 2 },
      { bookId: 'b', quantity: 4 },
    ]);
  });

  it('allocate empieza por la bodega con más disponible y reparte el resto', () => {
    expect(
      allocate(
        [
          { warehouseId: 'BOG', available: 3 },
          { warehouseId: 'MED', available: 2 },
        ],
        4,
      ),
    ).toEqual([
      { warehouseId: 'BOG', quantity: 3 },
      { warehouseId: 'MED', quantity: 1 },
    ]);
  });

  it('allocate devuelve [] si entre todas las bodegas no alcanza', () => {
    expect(allocate([{ warehouseId: 'BOG', available: 1 }], 2)).toEqual([]);
  });
});
