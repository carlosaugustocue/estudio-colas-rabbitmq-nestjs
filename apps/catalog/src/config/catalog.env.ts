import { z } from 'zod';

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

/** Las variables del almacenamiento de portadas van todas o ninguna. */
const COVER_STORAGE_VARS = [
  'COVERS_S3_ENDPOINT',
  'COVERS_S3_BUCKET',
  'COVERS_S3_ACCESS_KEY_ID',
  'COVERS_S3_SECRET_ACCESS_KEY',
] as const;
import { baseEnvSchema, rabbitEnvSchema } from '@bookstore/common';

export const catalogEnvSchema = baseEnvSchema
  .extend(rabbitEnvSchema.shape)
  .extend({
    RABBITMQ_CATALOG_PASSWORD: z.string().min(16),
    POSTGRES_HOST: z.string().min(1),
    POSTGRES_PORT: z.coerce.number().int().positive(),
    CATALOG_DB_PASSWORD: z.string().min(16),
    CATALOG_MIGRATIONS_DIR: z.string().default('apps/catalog/drizzle'),
    CATALOG_PORT: z.coerce.number().int().positive().default(3002),
    /**
     * Almacenamiento compatible con S3 (MinIO, Cloudflare R2, AWS) para las
     * portadas. Sin él, catalog funciona y las rutas de portadas responden 503.
     */
    COVERS_S3_ENDPOINT: optional(z.url()),
    /** Dirección con la que el cliente llega al almacenamiento (firma las subidas). */
    COVERS_S3_PUBLIC_ENDPOINT: optional(z.url()),
    COVERS_S3_BUCKET: optional(z.string().min(3).max(63)),
    COVERS_S3_REGION: z.string().min(1).default('us-east-1'),
    COVERS_S3_ACCESS_KEY_ID: optional(z.string().min(3)),
    COVERS_S3_SECRET_ACCESS_KEY: optional(z.string().min(8)),
    /** Base pública de lectura (un CDN o el bucket público). Por defecto, endpoint público + bucket. */
    COVERS_PUBLIC_URL: optional(z.url()),
    /** MinIO y casi todo lo autoalojado: https://endpoint/bucket/clave. */
    COVERS_S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
  })
  .refine(
    (env) => {
      const set = COVER_STORAGE_VARS.filter((name) => env[name] !== undefined);
      return set.length === 0 || set.length === COVER_STORAGE_VARS.length;
    },
    {
      message: `${COVER_STORAGE_VARS.join(', ')} van juntas (o ninguna)`,
      path: ['COVERS_S3_ENDPOINT'],
    },
  );

export type CatalogEnv = z.infer<typeof catalogEnvSchema>;
