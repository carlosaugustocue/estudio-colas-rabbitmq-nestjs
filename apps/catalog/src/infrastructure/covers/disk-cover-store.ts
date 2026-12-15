import { StorageFileNotFoundError, type StorageDisk } from '@nestjs/storage';
import type { BookCover } from '@bookstore/contracts';
import {
  coverKeys,
  type CoverStore,
  type ProcessedCover,
  type UploadRead,
} from '../../domain/ports.js';

/** Las portadas no cambian nunca en su URL (cada subida tiene su id): caché de un año. */
const COVER_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const UPLOAD_URL_TTL = '10m';

/**
 * CoverStore sobre los discos de @nestjs/storage (S3, MinIO, R2; en memoria
 * en los tests). `signer` firma las subidas con la dirección pública del
 * almacenamiento, que es la que usará el cliente; `disk` lee y escribe por la
 * red interna. Pueden ser el mismo disco.
 */
export class DiskCoverStore implements CoverStore {
  constructor(
    private readonly disk: StorageDisk,
    private readonly signer: StorageDisk = disk,
  ) {}

  async signUpload(key: string, contentType: string, contentLength: number) {
    const signed = await this.signer.signedUpload(key, {
      contentType,
      contentLength,
      expiresIn: UPLOAD_URL_TTL,
    });
    return {
      url: signed.url,
      headers: signed.headers,
      expiresAt: signed.expiresAt,
    };
  }

  async readUpload(key: string, maxBytes: number): Promise<UploadRead> {
    try {
      // Primero el tamaño: nunca se trae a memoria un archivo más grande que el límite.
      const { size } = await this.disk.stat(key);
      if (size > maxBytes) return { status: 'too-large', size };
      return { status: 'ok', bytes: await this.disk.getBuffer(key) };
    } catch (error: unknown) {
      if (error instanceof StorageFileNotFoundError) return { status: 'missing' };
      throw error;
    }
  }

  async saveCover(baseKey: string, cover: ProcessedCover): Promise<void> {
    const options = {
      contentType: 'image/webp',
      cacheControl: COVER_CACHE_CONTROL,
    };
    await Promise.all([
      this.disk.put(coverKeys.thumb(baseKey), cover.thumb, options),
      this.disk.put(coverKeys.detail(baseKey), cover.detail, options),
    ]);
  }

  async delete(keys: string[]): Promise<void> {
    if (keys.length > 0) await this.disk.delete(keys);
  }

  urls(baseKey: string): BookCover {
    return {
      thumbUrl: this.disk.url(coverKeys.thumb(baseKey)),
      detailUrl: this.disk.url(coverKeys.detail(baseKey)),
    };
  }
}
