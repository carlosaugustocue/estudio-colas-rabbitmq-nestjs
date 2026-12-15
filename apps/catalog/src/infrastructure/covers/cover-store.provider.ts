import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Disk } from '@nestjs/storage';
import type { CatalogEnv } from '../../config/catalog.env.js';
import { CATALOG_PORTS, type CoverStore } from '../../domain/ports.js';
import { DiskCoverStore } from './disk-cover-store.js';

/**
 * Dos discos S3 sobre el mismo bucket: uno lee y escribe por la dirección
 * interna (en Docker, http://storage:8333) y otro solo firma las subidas con la
 * dirección pública, porque la firma incluye el host al que llega el cliente.
 * Sin configuración, null: las portadas quedan deshabilitadas.
 */
export const coverStoreProvider: Provider = {
  provide: CATALOG_PORTS.COVER_STORE,
  inject: [ConfigService],
  useFactory: (config: ConfigService<CatalogEnv, true>): CoverStore | null => {
    const get = <K extends keyof CatalogEnv>(key: K) =>
      config.get(key, { infer: true });
    const endpoint = get('COVERS_S3_ENDPOINT');
    const bucket = get('COVERS_S3_BUCKET');
    const accessKeyId = get('COVERS_S3_ACCESS_KEY_ID');
    const secretAccessKey = get('COVERS_S3_SECRET_ACCESS_KEY');
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;

    const publicEndpoint = get('COVERS_S3_PUBLIC_ENDPOINT') ?? endpoint;
    const disk = (url: string) =>
      new S3Disk({
        bucket,
        endpoint: url,
        region: get('COVERS_S3_REGION'),
        forcePathStyle: get('COVERS_S3_FORCE_PATH_STYLE'),
        credentials: { accessKeyId, secretAccessKey },
        publicUrl:
          get('COVERS_PUBLIC_URL') ??
          `${publicEndpoint.replace(/\/$/, '')}/${bucket}/`,
        timeout: '30s',
      });
    return new DiskCoverStore(disk(endpoint), disk(publicEndpoint));
  },
};
