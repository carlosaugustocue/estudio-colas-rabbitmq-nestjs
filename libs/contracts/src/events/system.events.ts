import { z } from 'zod';

/**
 * Evento de diagnóstico de la fase 0: el gateway lo publica y él mismo lo
 * consume, para comprobar de punta a punta exchanges, permisos y headers.
 */
export const SYSTEM_EVENTS = {
  PING: 'system.ping',
} as const;

export const systemPingSchema = z.object({
  message: z.string().min(1).max(200),
  sentAt: z.iso.datetime(),
});

export type SystemPingPayload = z.infer<typeof systemPingSchema>;

export const SYSTEM_PING_SCHEMA_VERSION = 1;
