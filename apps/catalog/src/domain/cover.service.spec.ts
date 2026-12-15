import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { InMemoryDisk } from '@nestjs/storage';
import { passthroughUnitOfWork } from '@bookstore/common';
import {
  COVER_MAX_BYTES,
  type Actor,
  type Book,
  type CoverUpload,
  type NewBook,
  type RpcResult,
} from '@bookstore/contracts';
import { DiskCoverStore } from '../infrastructure/covers/disk-cover-store.js';
import { SharpCoverProcessor } from '../infrastructure/covers/sharp-cover-processor.js';
import { CoverService } from './cover.service.js';
import { coverKeys } from './ports.js';
import { InMemoryBooks, RecordingCatalogEvents } from './testing/fakes.js';

const admin: Actor = { id: randomUUID(), role: 'ADMIN' };
const customer: Actor = { id: randomUUID(), role: 'CUSTOMER' };
const PUBLIC_URL = 'https://cdn.libreria.test/portadas/';

const book: NewBook = {
  isbn: '9780307474728',
  title: 'Cien años de soledad',
  authors: ['Gabriel García Márquez'],
  publisher: null,
  categories: ['novela'],
  description: null,
  priceCents: 6_500_000,
  publishedYear: 1967,
};

const jpeg = () =>
  sharp({
    create: { width: 400, height: 600, channels: 3, background: '#2f4f4f' },
  })
    .jpeg()
    .toBuffer();

async function setup(options: { storage?: boolean } = {}) {
  const books = new InMemoryBooks();
  const events = new RecordingCatalogEvents();
  const disk = new InMemoryDisk({
    publicUrl: PUBLIC_URL,
    signedUrls: {
      baseUrl: 'https://storage.libreria.test/upload',
      keys: ['clave-de-pruebas-de-32-caracteres-o-mas'],
    },
  });
  const store = options.storage === false ? null : new DiskCoverStore(disk);
  const service = new CoverService(
    books,
    events,
    passthroughUnitOfWork,
    store,
    new SharpCoverProcessor(),
  );
  const record = await books.create(book);
  return { service, books, events, disk, bookId: record.id };
}

type Setup = Awaited<ReturnType<typeof setup>>;

function unwrap<T>(result: RpcResult<T>): T {
  if (!result.ok)
    throw new Error(`Se esperaba ok y llegó ${result.error.code}`);
  return result.data;
}

const codeOf = <T>(result: RpcResult<T>) =>
  result.ok ? 'OK' : result.error.code;

const requestUpload = async (s: Setup, bytes: Buffer): Promise<CoverUpload> =>
  unwrap(
    await s.service.createUpload({
      actor: admin,
      bookId: s.bookId,
      contentType: 'image/jpeg',
      contentLength: bytes.length,
    }),
  );

/** Lo que haría el navegador con la URL firmada: dejar el archivo en la clave de subida. */
const upload = async (s: Setup, bytes: Buffer): Promise<string> => {
  const { uploadId } = await requestUpload(s, bytes);
  await s.disk.put(coverKeys.upload(s.bookId, uploadId), bytes);
  return uploadId;
};

const versionOf = (s: Setup) => s.books.rows.get(s.bookId)!.version;

const attach = (s: Setup, uploadId: string, version = versionOf(s)) =>
  s.service.attach({ actor: admin, bookId: s.bookId, version, uploadId });

const keysIn = async (s: Setup) => {
  const keys: string[] = [];
  for await (const entry of s.disk.listAll()) keys.push(entry.key);
  return keys.sort();
};

describe('URL firmada para subir la portada', () => {
  it('solo un admin la pide; es un PUT con el tipo exacto y vence en 10 minutos', async () => {
    const s = await setup();
    const bytes = await jpeg();
    expect(
      codeOf(
        await s.service.createUpload({
          actor: customer,
          bookId: s.bookId,
          contentType: 'image/jpeg',
          contentLength: bytes.length,
        }),
      ),
    ).toBe('FORBIDDEN');

    const signed = await requestUpload(s, bytes);
    expect(signed.method).toBe('PUT');
    expect(
      signed.headers['Content-Type'] ?? signed.headers['content-type'],
    ).toBe('image/jpeg');
    const minutes = (Date.parse(signed.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9);
    expect(minutes).toBeLessThanOrEqual(10);
  });

  it('libro inexistente → NOT_FOUND; sin almacenamiento configurado → UNAVAILABLE', async () => {
    const s = await setup();
    const other = await s.service.createUpload({
      actor: admin,
      bookId: randomUUID(),
      contentType: 'image/png',
      contentLength: 10,
    });
    expect(codeOf(other)).toBe('NOT_FOUND');

    const disabled = await setup({ storage: false });
    const res = await disabled.service.createUpload({
      actor: admin,
      bookId: disabled.bookId,
      contentType: 'image/png',
      contentLength: 10,
    });
    expect(codeOf(res)).toBe('UNAVAILABLE');
  });
});

describe('confirmar la portada', () => {
  it('procesa la imagen, guarda los dos tamaños, borra el original y anuncia book.updated', async () => {
    const s = await setup();
    const uploadId = await upload(s, await jpeg());

    const updated: Book = unwrap(await attach(s, uploadId));

    const base = coverKeys.base(s.bookId, uploadId);
    expect(updated.cover).toEqual({
      thumbUrl: `${PUBLIC_URL}${coverKeys.thumb(base)}`,
      detailUrl: `${PUBLIC_URL}${coverKeys.detail(base)}`,
    });
    expect(updated.version).toBe(2);
    expect(await keysIn(s)).toEqual(coverKeys.files(base).sort());
    const stored = await s.disk.stat(coverKeys.thumb(base));
    expect(stored.contentType).toBe('image/webp');
    expect(stored.cacheControl).toContain('immutable');
    expect(s.events.published).toEqual([
      {
        name: 'book.updated',
        bookId: s.bookId,
        version: 2,
        details: ['cover'],
      },
    ]);
  });

  it('confirmar dos veces la misma subida no es error ni repite el evento', async () => {
    const s = await setup();
    const uploadId = await upload(s, await jpeg());
    unwrap(await attach(s, uploadId));
    const again = unwrap(await attach(s, uploadId, 1));
    expect(again.version).toBe(2);
    expect(s.events.published).toHaveLength(1);
  });

  it('reemplazar la portada borra los archivos de la anterior', async () => {
    const s = await setup();
    const first = await upload(s, await jpeg());
    unwrap(await attach(s, first));
    const second = await upload(s, await jpeg());
    unwrap(await attach(s, second));
    expect(await keysIn(s)).toEqual(
      coverKeys.files(coverKeys.base(s.bookId, second)).sort(),
    );
  });

  it('sin subir nada → VALIDATION_FAILED, y el libro no cambia', async () => {
    const s = await setup();
    const { uploadId } = await requestUpload(s, await jpeg());
    expect(codeOf(await attach(s, uploadId))).toBe('VALIDATION_FAILED');
    expect(versionOf(s)).toBe(1);
  });

  it('un archivo que no es imagen se rechaza y se borra', async () => {
    const s = await setup();
    const uploadId = await upload(
      s,
      Buffer.from('<?php system($_GET["c"]); ?>'),
    );
    const result = await attach(s, uploadId);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'VALIDATION_FAILED',
        message: expect.stringMatching(/no es una imagen/),
      },
    });
    expect(await keysIn(s)).toEqual([]);
    expect(s.events.published).toEqual([]);
  });

  it('un archivo de más de 2 MB se rechaza sin leerlo entero', async () => {
    const s = await setup();
    const uploadId = randomUUID();
    await s.disk.put(
      coverKeys.upload(s.bookId, uploadId),
      Buffer.alloc(COVER_MAX_BYTES + 1),
    );
    const result = await attach(s, uploadId);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED' },
    });
    expect(await keysIn(s)).toEqual([]);
  });

  it('versión vieja → CONFLICT; un cliente → FORBIDDEN', async () => {
    const s = await setup();
    const uploadId = await upload(s, await jpeg());
    expect(codeOf(await attach(s, uploadId, 7))).toBe('CONFLICT');
    expect(
      codeOf(
        await s.service.attach({
          actor: customer,
          bookId: s.bookId,
          version: 1,
          uploadId,
        }),
      ),
    ).toBe('FORBIDDEN');
  });
});

describe('quitar la portada', () => {
  it('deja el libro sin portada, borra los archivos y anuncia el cambio; repetirlo no hace nada', async () => {
    const s = await setup();
    unwrap(await attach(s, await upload(s, await jpeg())));
    const removed = unwrap(
      await s.service.remove({ actor: admin, bookId: s.bookId, version: 2 }),
    );
    expect(removed.cover).toBeNull();
    expect(await keysIn(s)).toEqual([]);
    expect(s.events.names()).toEqual(['book.updated', 'book.updated']);

    unwrap(
      await s.service.remove({ actor: admin, bookId: s.bookId, version: 3 }),
    );
    expect(s.events.published).toHaveLength(2);
  });
});
