import type { NewOutboxMessage, OutboxMessage } from '@nestjs/outbox';
import type { ExchangeName, MessageMetadata } from '@bookstore/contracts';
import { TRACE_CONTEXT_HEADER } from '../telemetry/trace-context.js';

/**
 * Cómo viaja un mensaje de RabbitMQ por la tabla del outbox:
 *   - id       = messageId (el mismo en cada reintento: los consumidores deduplican por él)
 *   - topic    = routing key
 *   - headers  = exchange de destino y los metadatos (correlación, productor, versión…)
 *   - key      = orden: los mensajes con la misma clave salen de uno en uno, en orden
 */
export const OUTBOX_HEADERS = {
  EXCHANGE: 'x-exchange',
  METADATA: 'x-metadata',
  /** Solo temporizadores: caducidad (ms) del mensaje en su cola de espera. */
  EXPIRATION_MS: 'x-expiration-ms',
  /** La traza activa al guardar el mensaje, para continuarla al publicar. */
  TRACE_CONTEXT: TRACE_CONTEXT_HEADER,
} as const;

/** El exchange por defecto de AMQP: la routing key es el nombre de la cola. */
export const DEFAULT_EXCHANGE = '';

export function toOutboxMessage<T extends object>(input: {
  exchange: ExchangeName | typeof DEFAULT_EXCHANGE;
  routingKey: string;
  payload: T;
  metadata: MessageMetadata;
  key?: string;
  expirationMs?: number;
  traceContext?: string;
}): NewOutboxMessage<T> {
  return {
    id: input.metadata.messageId,
    topic: input.routingKey,
    payload: input.payload,
    key: input.key ?? null,
    headers: {
      [OUTBOX_HEADERS.EXCHANGE]: input.exchange,
      [OUTBOX_HEADERS.METADATA]: JSON.stringify(input.metadata),
      ...(input.traceContext === undefined
        ? {}
        : { [OUTBOX_HEADERS.TRACE_CONTEXT]: input.traceContext }),
      ...(input.expirationMs === undefined
        ? {}
        : {
            [OUTBOX_HEADERS.EXPIRATION_MS]: String(
              Math.max(0, Math.round(input.expirationMs)),
            ),
          }),
    },
  };
}

export class MalformedOutboxMessageError extends Error {
  constructor(id: string, field: string) {
    super(`Mensaje ${id} del outbox sin "${field}"`);
    this.name = 'MalformedOutboxMessageError';
  }
}

/** Lo inverso: de la fila del outbox a lo que necesita `amqp.publish`. */
export function fromOutboxMessage(message: OutboxMessage): {
  exchange: string;
  routingKey: string;
  payload: unknown;
  metadata: MessageMetadata;
  expiration?: string;
  traceContext?: string;
} {
  const exchange = message.headers[OUTBOX_HEADERS.EXCHANGE];
  const rawMetadata = message.headers[OUTBOX_HEADERS.METADATA];
  // El exchange por defecto es la cadena vacía: se comprueba que exista, no que tenga texto.
  if (exchange === undefined) {
    throw new MalformedOutboxMessageError(message.id, OUTBOX_HEADERS.EXCHANGE);
  }
  if (!rawMetadata) {
    throw new MalformedOutboxMessageError(message.id, OUTBOX_HEADERS.METADATA);
  }
  return {
    exchange,
    routingKey: message.topic,
    payload: message.payload,
    metadata: JSON.parse(rawMetadata) as MessageMetadata,
    ...(message.headers[OUTBOX_HEADERS.EXPIRATION_MS] === undefined
      ? {}
      : { expiration: message.headers[OUTBOX_HEADERS.EXPIRATION_MS] }),
    ...(message.headers[OUTBOX_HEADERS.TRACE_CONTEXT] === undefined
      ? {}
      : { traceContext: message.headers[OUTBOX_HEADERS.TRACE_CONTEXT] }),
  };
}
