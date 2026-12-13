import { passthroughUnitOfWork } from '@bookstore/common';
import { randomUUID } from 'node:crypto';
import type {
  Actor,
  BookSnapshotEvent,
  Movement,
  RpcResult,
} from '@bookstore/contracts';
import { InventoryService, signedQuantity } from './inventory.service.js';
import { crossedLowThreshold } from './stock-alerts.js';
import {
  InMemoryInventory,
  RecordingInventoryEvents,
} from './testing/fakes.js';

const warehouse: Actor = { id: randomUUID(), role: 'WAREHOUSE' };
const customer: Actor = { id: randomUUID(), role: 'CUSTOMER' };

function setup() {
  const repository = new InMemoryInventory();
  const events = new RecordingInventoryEvents();
  return {
    service: new InventoryService(repository, events, passthroughUnitOfWork),
    repository,
    events,
  };
}

const snapshot = (
  overrides: Partial<BookSnapshotEvent> = {},
): BookSnapshotEvent => ({
  bookId: '0b6f8a1e-6a8e-4c1e-9d5e-3f2a1b0c9d8e',
  isbn: '9780307474728',
  title: 'Cien años de soledad',
  priceCents: 6_500_000,
  categories: ['novela'],
  active: true,
  version: 1,
  changedFields: [],
  ...overrides,
});

const errorCode = <T>(result: RpcResult<T>) =>
  result.ok ? 'OK' : result.error.code;

async function withBook(s: ReturnType<typeof setup>) {
  await s.service.onBookSnapshot(snapshot(), randomUUID());
  return snapshot().bookId;
}

const move = (
  s: ReturnType<typeof setup>,
  bookId: string,
  movement: Movement,
  actor: Actor = warehouse,
) =>
  s.service.recordMovement({
    actor,
    bookId,
    warehouseCode: 'BOG-01',
    movement,
  });

describe('InventoryService.onBookSnapshot', () => {
  it('registra el libro nuevo que anuncia catalog', async () => {
    const s = setup();
    expect(await s.service.onBookSnapshot(snapshot(), 'm-1')).toBe('applied');
    expect(s.repository.books.get(snapshot().bookId)?.title).toBe(
      'Cien años de soledad',
    );
  });

  it('idempotencia: el mismo mensaje entregado dos veces se aplica una sola vez', async () => {
    const s = setup();
    await s.service.onBookSnapshot(snapshot(), 'm-1');
    expect(await s.service.onBookSnapshot(snapshot(), 'm-1')).toBe('duplicate');
  });

  it('orden: una versión vieja que llega tarde no pisa la nueva', async () => {
    const s = setup();
    await s.service.onBookSnapshot(
      snapshot({ version: 3, title: 'Nuevo' }),
      'm-3',
    );
    const outcome = await s.service.onBookSnapshot(
      snapshot({ version: 2, title: 'Viejo' }),
      'm-2',
    );
    expect(outcome).toBe('stale');
    expect(s.repository.books.get(snapshot().bookId)?.title).toBe('Nuevo');
  });

  it('book.deactivated deja el libro como no vendible', async () => {
    const s = setup();
    await s.service.onBookSnapshot(snapshot(), 'm-1');
    await s.service.onBookSnapshot(
      snapshot({ version: 2, active: false }),
      'm-2',
    );
    expect(s.repository.books.get(snapshot().bookId)?.sellable).toBe(false);
  });
});

describe('InventoryService.recordMovement', () => {
  it('una entrada suma stock y queda en el kardex', async () => {
    const s = setup();
    const bookId = await withBook(s);
    const result = await move(s, bookId, { type: 'RECEIPT', quantity: 10 });

    expect(result).toMatchObject({
      ok: true,
      data: {
        movement: { type: 'RECEIPT', quantity: 10, balanceAfter: 10 },
        stock: { totalAvailable: 10 },
      },
    });
    expect(s.repository.movements).toHaveLength(1);
  });

  it('una baja resta y no puede dejar el stock negativo', async () => {
    const s = setup();
    const bookId = await withBook(s);
    await move(s, bookId, { type: 'RECEIPT', quantity: 2 });
    const tooMuch = await move(s, bookId, {
      type: 'WRITE_OFF',
      quantity: 3,
      reason: 'Libros mojados',
    });

    expect(errorCode(tooMuch)).toBe('INSUFFICIENT_STOCK');
    expect((await s.repository.getBookStock(bookId))?.totalAvailable).toBe(2);
  });

  it('libro que inventory aún no conoce → NOT_FOUND (consistencia eventual)', async () => {
    const s = setup();
    const result = await move(s, randomUUID(), {
      type: 'RECEIPT',
      quantity: 1,
    });
    expect(errorCode(result)).toBe('NOT_FOUND');
  });

  it('bodega inexistente → NOT_FOUND', async () => {
    const s = setup();
    const bookId = await withBook(s);
    const result = await s.service.recordMovement({
      actor: warehouse,
      bookId,
      warehouseCode: 'CAL-09',
      movement: { type: 'RECEIPT', quantity: 1 },
    });
    expect(errorCode(result)).toBe('NOT_FOUND');
  });

  it('un cliente no puede mover stock', async () => {
    const s = setup();
    const bookId = await withBook(s);
    const result = await move(
      s,
      bookId,
      { type: 'RECEIPT', quantity: 1 },
      customer,
    );
    expect(errorCode(result)).toBe('FORBIDDEN');
    expect(s.repository.movements).toHaveLength(0);
  });
});

describe('alerta de stock bajo', () => {
  it('publica stock.low al cruzar el umbral (3) hacia abajo, una sola vez', async () => {
    const s = setup();
    const bookId = await withBook(s);
    await move(s, bookId, { type: 'RECEIPT', quantity: 5 });
    await move(s, bookId, {
      type: 'WRITE_OFF',
      quantity: 2,
      reason: 'Dañados',
    }); // 3: cruza
    await move(s, bookId, { type: 'WRITE_OFF', quantity: 1, reason: 'Dañado' }); // 2: ya estaba abajo

    expect(s.events.lowStock).toEqual([
      expect.objectContaining({ bookId, available: 3, threshold: 3 }),
    ]);
  });

  it('no alerta por libros que ya no se venden', async () => {
    const s = setup();
    const bookId = await withBook(s);
    await move(s, bookId, { type: 'RECEIPT', quantity: 5 });
    await s.service.onBookSnapshot(
      snapshot({ version: 2, active: false }),
      'm-2',
    );
    await move(s, bookId, {
      type: 'WRITE_OFF',
      quantity: 5,
      reason: 'Retirados',
    });

    expect(s.events.lowStock).toHaveLength(0);
  });
});

describe('consultas', () => {
  it('disponibilidad pública: no vendible = sin stock aunque haya unidades', async () => {
    const s = setup();
    const bookId = await withBook(s);
    await move(s, bookId, { type: 'RECEIPT', quantity: 4 });
    await s.service.onBookSnapshot(
      snapshot({ version: 2, active: false }),
      'm-2',
    );

    expect(await s.service.availability({ bookIds: [bookId] })).toEqual({
      ok: true,
      data: [{ bookId, available: 4, inStock: false }],
    });
  });

  it('stock, kardex y bodegas son solo para el personal', async () => {
    const s = setup();
    const bookId = await withBook(s);
    const page = { page: 1, pageSize: 20 };

    expect(
      errorCode(await s.service.getStock({ actor: customer, bookId })),
    ).toBe('FORBIDDEN');
    expect(
      errorCode(
        await s.service.listMovements({ actor: customer, bookId, ...page }),
      ),
    ).toBe('FORBIDDEN');
    expect(errorCode(await s.service.listWarehouses({ actor: customer }))).toBe(
      'FORBIDDEN',
    );
    expect(
      errorCode(await s.service.getStock({ actor: warehouse, bookId })),
    ).toBe('OK');
    expect(
      errorCode(
        await s.service.listMovements({ actor: warehouse, bookId, ...page }),
      ),
    ).toBe('OK');
    expect(
      errorCode(await s.service.listWarehouses({ actor: warehouse })),
    ).toBe('OK');
  });

  it('stock de un libro desconocido → NOT_FOUND', async () => {
    const s = setup();
    expect(
      errorCode(
        await s.service.getStock({ actor: warehouse, bookId: randomUUID() }),
      ),
    ).toBe('NOT_FOUND');
  });
});

describe('reglas puras', () => {
  it('signedQuantity: la baja resta, el ajuste respeta su signo', () => {
    expect(signedQuantity({ type: 'RECEIPT', quantity: 4 })).toBe(4);
    expect(
      signedQuantity({ type: 'WRITE_OFF', quantity: 4, reason: 'x y z' }),
    ).toBe(-4);
    expect(
      signedQuantity({ type: 'ADJUSTMENT', quantity: -2, reason: 'conteo' }),
    ).toBe(-2);
  });

  it('crossedLowThreshold solo es true al pasar de arriba a abajo', () => {
    expect(crossedLowThreshold(4, 3, 3)).toBe(true);
    expect(crossedLowThreshold(3, 2, 3)).toBe(false);
    expect(crossedLowThreshold(2, 5, 3)).toBe(false);
  });
});
