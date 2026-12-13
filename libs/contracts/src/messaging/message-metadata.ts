/** Nombres de los servicios: también son el usuario de RabbitMQ y el prefijo de sus colas. */
export const SERVICE_NAMES = [
  'gateway',
  'auth',
  'catalog',
  'inventory',
  'orders',
  'promotions',
  'payments',
  'notifications',
] as const;

export type ServiceName = (typeof SERVICE_NAMES)[number];

/**
 * Metadatos que viajan con cada mensaje. Los cuatro primeros van en las
 * propiedades AMQP estándar (messageId, correlationId, appId, timestamp);
 * el resto, en los headers.
 */
export interface MessageMetadata {
  /** Único por mensaje: sirve para detectar duplicados (idempotencia). */
  messageId: string;
  /** El mismo en toda la cadena: permite seguir un pedido de punta a punta. */
  correlationId: string;
  /** Servicio que publicó el mensaje. */
  producer: ServiceName;
  /** Momento en que se publicó (ISO 8601). */
  occurredAt: string;
  /** messageId del mensaje que provocó este (vacío si vino de una petición HTTP). */
  causationId?: string;
  /** Versión del contrato del payload, para poder evolucionarlo sin romper consumidores. */
  schemaVersion: number;
}

/** Nombres de los headers AMQP propios del proyecto. */
export const MESSAGE_HEADERS = {
  /** En RPC, la propiedad AMQP correlationId la usa la librería para emparejar la respuesta; el trazado viaja aquí. */
  CORRELATION_ID: 'x-correlation-id',
  CAUSATION_ID: 'x-causation-id',
  SCHEMA_VERSION: 'x-schema-version',
  OCCURRED_AT: 'x-occurred-at',
  /**
   * En RPC: el access token del usuario (firmado por auth, RS256). El servicio
   * que recibe lo verifica con la llave pública y comprueba que coincida con
   * el `actor` de la petición. Nunca se registra en los logs.
   */
  ACTOR_TOKEN: 'x-actor-token',
} as const;

/** Datos de trazado que un servicio pasa al publicar un mensaje provocado por otro. */
export interface MessageTrace {
  correlationId?: string;
  causationId?: string;
}
