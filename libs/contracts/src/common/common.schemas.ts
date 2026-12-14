import { z } from 'zod';
import { ROLES } from '../auth/roles.js';

/**
 * Quién pide la operación. El gateway lo saca del JWT ya verificado y lo
 * envía en cada RPC de escritura; el servicio vuelve a comprobar el rol
 * (defensa en profundidad: no se fía solo de que el gateway lo filtró).
 */
export const actorSchema = z.object({
  id: z.uuid(),
  role: z.enum(ROLES),
  /**
   * Opcional: lo manda el gateway desde el token. Si dice true, el interceptor
   * de identidad exige que el token firmado también lo diga.
   */
  emailVerified: z.boolean().optional(),
});

export type Actor = z.infer<typeof actorSchema>;

export const MAX_PAGE_SIZE = 50;

/** Paginación. Usa coerce porque en HTTP llega como texto en la query string. */
export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
});

export type Pagination = z.infer<typeof paginationSchema>;

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
