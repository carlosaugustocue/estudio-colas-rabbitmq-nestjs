import { passthroughUnitOfWork } from '@bookstore/common';
import { randomUUID } from 'node:crypto';
import type { Actor, Book, NewBook, RpcResult } from '@bookstore/contracts';
import { CatalogService, effectiveChanges } from './catalog.service.js';
import { InMemoryBooks, RecordingCatalogEvents } from './testing/fakes.js';

const admin: Actor = { id: randomUUID(), role: 'ADMIN' };
const customer: Actor = { id: randomUUID(), role: 'CUSTOMER' };

const cienAnos: NewBook = {
  isbn: '9780307474728',
  title: 'Cien años de soledad',
  authors: ['Gabriel García Márquez'],
  publisher: 'Vintage Español',
  categories: ['novela', 'realismo-magico'],
  description: null,
  priceCents: 6_500_000,
  publishedYear: 1967,
};

function setup() {
  const books = new InMemoryBooks();
  const events = new RecordingCatalogEvents();
  return {
    service: new CatalogService(books, events, passthroughUnitOfWork, null),
    books,
    events,
  };
}

function unwrap<T>(result: RpcResult<T>): T {
  if (!result.ok)
    throw new Error(`Se esperaba ok y llegó ${result.error.code}`);
  return result.data;
}

const errorCode = <T>(result: RpcResult<T>) =>
  result.ok ? 'OK' : result.error.code;

async function created(s: ReturnType<typeof setup>): Promise<Book> {
  return unwrap(await s.service.create({ actor: admin, book: cienAnos }));
}

describe('CatalogService.create', () => {
  it('guarda el libro en versión 1 y publica book.created', async () => {
    const s = setup();
    const book = await created(s);

    expect(book).toMatchObject({ version: 1, active: true, currency: 'COP' });
    expect(s.events.published).toEqual([
      { name: 'book.created', bookId: book.id, version: 1, details: [] },
    ]);
  });

  it('rechaza a quien no es ADMIN sin guardar ni publicar', async () => {
    const s = setup();
    const result = await s.service.create({ actor: customer, book: cienAnos });

    expect(errorCode(result)).toBe('FORBIDDEN');
    expect(s.books.rows.size).toBe(0);
    expect(s.events.published).toHaveLength(0);
  });

  it('responde CONFLICT con un ISBN repetido', async () => {
    const s = setup();
    await created(s);
    const again = await s.service.create({ actor: admin, book: cienAnos });

    expect(errorCode(again)).toBe('CONFLICT');
    expect(s.events.names()).toEqual(['book.created']);
  });
});

describe('CatalogService.update', () => {
  it('sube la versión y publica book.updated con los campos cambiados', async () => {
    const s = setup();
    const book = await created(s);
    const updated = unwrap(
      await s.service.update({
        actor: admin,
        bookId: book.id,
        version: 1,
        changes: { title: 'Cien años de soledad (edición conmemorativa)' },
      }),
    );

    expect(updated.version).toBe(2);
    expect(s.events.published.at(-1)).toMatchObject({
      name: 'book.updated',
      version: 2,
      details: ['title'],
    });
  });

  it('un cambio de precio publica además book.price-changed', async () => {
    const s = setup();
    const book = await created(s);
    await s.service.update({
      actor: admin,
      bookId: book.id,
      version: 1,
      changes: { priceCents: 5_900_000 },
    });

    expect(s.events.names()).toEqual([
      'book.created',
      'book.updated',
      'book.price-changed',
    ]);
    expect(s.events.published.at(-1)?.details).toEqual({
      from: 6_500_000,
      to: 5_900_000,
    });
  });

  it('bloqueo optimista: una versión vieja da CONFLICT y no pisa el cambio ajeno', async () => {
    const s = setup();
    const book = await created(s);
    // Dos admins leyeron la versión 1; el primero guarda.
    await s.service.update({
      actor: admin,
      bookId: book.id,
      version: 1,
      changes: { priceCents: 5_000_000 },
    });
    // El segundo intenta guardar con la versión que leyó.
    const late = await s.service.update({
      actor: admin,
      bookId: book.id,
      version: 1,
      changes: { priceCents: 7_000_000 },
    });

    expect(errorCode(late)).toBe('CONFLICT');
    expect(s.books.rows.get(book.id)?.priceCents).toBe(5_000_000);
  });

  it('si los valores no cambian de verdad, no sube versión ni publica', async () => {
    const s = setup();
    const book = await created(s);
    const same = unwrap(
      await s.service.update({
        actor: admin,
        bookId: book.id,
        version: 1,
        changes: { authors: ['Gabriel García Márquez'] },
      }),
    );

    expect(same.version).toBe(1);
    expect(s.events.names()).toEqual(['book.created']);
  });

  it('NOT_FOUND si el libro no existe y FORBIDDEN si no es admin', async () => {
    const s = setup();
    const book = await created(s);
    const missing = await s.service.update({
      actor: admin,
      bookId: randomUUID(),
      version: 1,
      changes: { title: 'X' },
    });
    const forbidden = await s.service.update({
      actor: customer,
      bookId: book.id,
      version: 1,
      changes: { title: 'X' },
    });

    expect(errorCode(missing)).toBe('NOT_FOUND');
    expect(errorCode(forbidden)).toBe('FORBIDDEN');
  });
});

describe('CatalogService.setStatus', () => {
  it('desactivar publica book.deactivated y lo oculta al público', async () => {
    const s = setup();
    const book = await created(s);
    const off = unwrap(
      await s.service.setStatus({
        actor: admin,
        bookId: book.id,
        version: 1,
        active: false,
      }),
    );

    expect(off).toMatchObject({ active: false, version: 2 });
    expect(s.events.names()).toContain('book.deactivated');
    expect(
      errorCode(
        await s.service.get({ bookId: book.id, includeInactive: false }),
      ),
    ).toBe('NOT_FOUND');
    expect(
      errorCode(
        await s.service.get({ bookId: book.id, includeInactive: true }),
      ),
    ).toBe('OK');
  });

  it('pedir el estado que ya tiene es idempotente: sin cambios ni eventos', async () => {
    const s = setup();
    const book = await created(s);
    const result = unwrap(
      await s.service.setStatus({
        actor: admin,
        bookId: book.id,
        version: 99,
        active: true,
      }),
    );

    expect(result.version).toBe(1);
    expect(s.events.names()).toEqual(['book.created']);
  });

  it('reactivar publica book.reactivated', async () => {
    const s = setup();
    const book = await created(s);
    await s.service.setStatus({
      actor: admin,
      bookId: book.id,
      version: 1,
      active: false,
    });
    await s.service.setStatus({
      actor: admin,
      bookId: book.id,
      version: 2,
      active: true,
    });

    expect(s.events.names().at(-1)).toBe('book.reactivated');
  });
});

describe('CatalogService.search', () => {
  it('pagina y por defecto omite los inactivos', async () => {
    const s = setup();
    const book = await created(s);
    await s.service.create({
      actor: admin,
      book: {
        ...cienAnos,
        isbn: '9788437604947',
        title: 'El amor en los tiempos del cólera',
      },
    });
    await s.service.setStatus({
      actor: admin,
      bookId: book.id,
      version: 1,
      active: false,
    });

    const page = unwrap(
      await s.service.search({ page: 1, pageSize: 10, includeInactive: false }),
    );
    expect(page).toMatchObject({ total: 1, page: 1, pageSize: 10 });
    expect(page.items[0].title).toBe('El amor en los tiempos del cólera');
  });
});

describe('effectiveChanges', () => {
  it('descarta los campos que no cambian, comparando arrays por contenido', async () => {
    const s = setup();
    const book = await created(s);
    const record = s.books.rows.get(book.id)!;

    expect(
      effectiveChanges(record, {
        categories: ['novela', 'realismo-magico'],
        priceCents: 1,
      }),
    ).toEqual({ priceCents: 1 });
  });
});
