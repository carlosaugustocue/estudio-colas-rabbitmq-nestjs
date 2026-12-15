import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  BOOK_EVENTS,
  COVER_MAX_BYTES,
  rpcFail,
  rpcOk,
  type AttachCoverRequest,
  type Book,
  type CoverUpload,
  type CreateCoverUploadRequest,
  type RemoveCoverRequest,
  type RpcResult,
} from '@bookstore/contracts';
import { UNIT_OF_WORK, type UnitOfWork } from '@bookstore/common';
import { toBook } from './catalog.service.js';
import {
  CATALOG_PORTS,
  InvalidImageError,
  coverKeys,
  type BookRecord,
  type BooksRepository,
  type CatalogEventsPublisher,
  type CoverImageProcessor,
  type CoverStore,
} from './ports.js';

const ADMIN_ONLY = 'Solo un administrador puede cambiar las portadas';
const BOOK_NOT_FOUND = 'Libro no encontrado';
const NOT_CONFIGURED =
  'Las portadas no están disponibles: falta configurar el almacenamiento';
const UPLOAD_MISSING =
  'No encontramos la imagen subida: súbela con la URL firmada (vence a los 10 minutos)';

const conflict = (current: BookRecord) =>
  rpcFail<Book>(
    'CONFLICT',
    `El libro cambió mientras lo editabas (versión actual ${current.version}); vuelve a cargarlo`,
  );

/**
 * Portadas en tres pasos: URL firmada para subir el original directo al
 * almacenamiento (sin pasar por RabbitMQ), confirmación (se valida y se
 * reprocesa a WebP sin metadatos) y, si se quiere, quitarla. El cambio de
 * portada se anuncia como book.updated, en la misma transacción (outbox).
 */
@Injectable()
export class CoverService {
  private readonly logger = new Logger(CoverService.name);

  constructor(
    @Inject(CATALOG_PORTS.BOOKS) private readonly books: BooksRepository,
    @Inject(CATALOG_PORTS.EVENTS)
    private readonly events: CatalogEventsPublisher,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CATALOG_PORTS.COVER_STORE)
    private readonly store: CoverStore | null,
    @Inject(CATALOG_PORTS.COVER_PROCESSOR)
    private readonly processor: CoverImageProcessor,
  ) {}

  async createUpload(
    req: CreateCoverUploadRequest,
  ): Promise<RpcResult<CoverUpload>> {
    if (req.actor.role !== 'ADMIN') return rpcFail('FORBIDDEN', ADMIN_ONLY);
    if (!this.store) return rpcFail('UNAVAILABLE', NOT_CONFIGURED);
    if (!(await this.books.findById(req.bookId))) {
      return rpcFail('NOT_FOUND', BOOK_NOT_FOUND);
    }
    const uploadId = randomUUID();
    const signed = await this.store.signUpload(
      coverKeys.upload(req.bookId, uploadId),
      req.contentType,
      req.contentLength,
    );
    return rpcOk({
      uploadId,
      url: signed.url,
      method: 'PUT',
      headers: signed.headers,
      expiresAt: signed.expiresAt.toISOString(),
    });
  }

  async attach(
    req: AttachCoverRequest,
    correlationId?: string,
  ): Promise<RpcResult<Book>> {
    if (req.actor.role !== 'ADMIN') return rpcFail('FORBIDDEN', ADMIN_ONLY);
    const store = this.store;
    if (!store) return rpcFail('UNAVAILABLE', NOT_CONFIGURED);
    const current = await this.books.findById(req.bookId);
    if (!current) return rpcFail('NOT_FOUND', BOOK_NOT_FOUND);

    const baseKey = coverKeys.base(req.bookId, req.uploadId);
    // Repetir la confirmación de una subida ya aplicada no es error.
    if (current.coverKey === baseKey) return rpcOk(toBook(current, store));
    if (current.version !== req.version) return conflict(current);

    const uploadKey = coverKeys.upload(req.bookId, req.uploadId);
    const read = await store.readUpload(uploadKey, COVER_MAX_BYTES);
    if (read.status === 'missing') {
      return rpcFail('VALIDATION_FAILED', UPLOAD_MISSING);
    }
    if (read.status === 'too-large') {
      await this.cleanUp(store, [uploadKey]);
      return rpcFail(
        'VALIDATION_FAILED',
        `La imagen pesa ${read.size} bytes; el máximo es ${COVER_MAX_BYTES}`,
      );
    }

    let processed;
    try {
      processed = await this.processor.process(read.bytes);
    } catch (error: unknown) {
      if (!(error instanceof InvalidImageError)) throw error;
      await this.cleanUp(store, [uploadKey]);
      return rpcFail('VALIDATION_FAILED', error.message);
    }
    await store.saveCover(baseKey, processed);

    const saved = await this.unitOfWork.run(async () => {
      const updated = await this.books.updateIfVersion(
        current.id,
        req.version,
        { coverKey: baseKey },
      );
      if (updated) {
        await this.events.bookChanged(
          BOOK_EVENTS.UPDATED,
          updated,
          ['cover'],
          correlationId,
        );
      }
      return updated;
    });
    if (!saved) {
      await this.cleanUp(store, coverKeys.files(baseKey));
      return conflict(current);
    }
    await this.cleanUp(store, [
      uploadKey,
      ...(current.coverKey ? coverKeys.files(current.coverKey) : []),
    ]);
    return rpcOk(toBook(saved, store));
  }

  async remove(
    req: RemoveCoverRequest,
    correlationId?: string,
  ): Promise<RpcResult<Book>> {
    if (req.actor.role !== 'ADMIN') return rpcFail('FORBIDDEN', ADMIN_ONLY);
    const current = await this.books.findById(req.bookId);
    if (!current) return rpcFail('NOT_FOUND', BOOK_NOT_FOUND);
    // Idempotente: sin portada no hay nada que quitar ni anunciar.
    if (!current.coverKey) return rpcOk(toBook(current, this.store));
    if (current.version !== req.version) return conflict(current);

    const saved = await this.unitOfWork.run(async () => {
      const updated = await this.books.updateIfVersion(
        current.id,
        req.version,
        { coverKey: null },
      );
      if (updated) {
        await this.events.bookChanged(
          BOOK_EVENTS.UPDATED,
          updated,
          ['cover'],
          correlationId,
        );
      }
      return updated;
    });
    if (!saved) return conflict(current);
    if (this.store) {
      await this.cleanUp(this.store, coverKeys.files(current.coverKey));
    }
    return rpcOk(toBook(saved, this.store));
  }

  /**
   * Borrar archivos sobrantes no debe tumbar un cambio ya guardado: si falla,
   * queda en el log (y las subidas pendientes caducan solas en el bucket).
   */
  private async cleanUp(store: CoverStore, keys: string[]): Promise<void> {
    try {
      await store.delete(keys);
    } catch (error: unknown) {
      this.logger.warn(
        { err: error, keys },
        'No se pudieron borrar archivos de portadas sobrantes',
      );
    }
  }
}
