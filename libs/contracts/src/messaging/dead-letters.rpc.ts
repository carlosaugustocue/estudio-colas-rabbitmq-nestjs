import { z } from 'zod';
import { actorSchema } from '../common/common.schemas.js';

/**
 * Administración de las DLQ. Cada servicio atiende la suya en
 * `<servicio>.dead-letters` (solo él puede leer sus colas); el gateway
 * reparte la petición del admin.
 */
export const deadLettersRoutingKey = (service: string): string =>
  `${service}.dead-letters`;

export const MAX_REPLAY_BATCH = 100;

export const deadLettersRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), actor: actorSchema }),
  z.object({
    action: z.literal('replay'),
    actor: actorSchema,
    /** Cola original (sin el sufijo .dlq). */
    queue: z.string().regex(/^[a-z]+(\.[a-z0-9-]+)+$/),
    limit: z.number().int().min(1).max(MAX_REPLAY_BATCH).default(10),
  }),
]);
export type DeadLettersRequest = z.infer<typeof deadLettersRequestSchema>;

export interface DeadLetterQueueInfo {
  /** Cola original; sus mensajes muertos están en `<queue>.dlq`. */
  queue: string;
  messages: number;
}

export interface ReplayResult {
  queue: string;
  replayed: number;
}
