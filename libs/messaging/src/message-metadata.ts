import { randomUUID } from 'node:crypto';
import type { ConsumeMessage, Options } from 'amqplib';
import {
  MESSAGE_HEADERS,
  SERVICE_NAMES,
  type MessageMetadata,
  type ServiceName,
} from '@bookstore/contracts';

export interface CreateMetadataInput {
  producer: ServiceName;
  schemaVersion: number;
  /** Si falta, el mensaje inicia una cadena nueva y su messageId pasa a ser el correlationId. */
  correlationId?: string;
  causationId?: string;
}

export interface MetadataDeps {
  newId: () => string;
  now: () => Date;
}

const defaultDeps: MetadataDeps = { newId: randomUUID, now: () => new Date() };

export function createMessageMetadata(
  input: CreateMetadataInput,
  deps: MetadataDeps = defaultDeps,
): MessageMetadata {
  const messageId = deps.newId();
  return {
    messageId,
    correlationId: input.correlationId ?? messageId,
    producer: input.producer,
    occurredAt: deps.now().toISOString(),
    schemaVersion: input.schemaVersion,
    ...(input.causationId ? { causationId: input.causationId } : {}),
  };
}

/** Traduce los metadatos a propiedades AMQP estándar + headers propios. */
export function toPublishOptions(meta: MessageMetadata): Options.Publish {
  return {
    persistent: true,
    contentType: 'application/json',
    messageId: meta.messageId,
    correlationId: meta.correlationId,
    appId: meta.producer,
    timestamp: Math.floor(new Date(meta.occurredAt).getTime() / 1000),
    headers: {
      [MESSAGE_HEADERS.SCHEMA_VERSION]: meta.schemaVersion,
      [MESSAGE_HEADERS.OCCURRED_AT]: meta.occurredAt,
      ...(meta.causationId
        ? { [MESSAGE_HEADERS.CAUSATION_ID]: meta.causationId }
        : {}),
    },
  };
}

export class InvalidMessageMetadataError extends Error {
  constructor(field: string) {
    super(`Mensaje con metadatos inválidos: falta o es incorrecto "${field}"`);
    this.name = 'InvalidMessageMetadataError';
  }
}

const isServiceName = (value: unknown): value is ServiceName =>
  typeof value === 'string' &&
  (SERVICE_NAMES as readonly string[]).includes(value);

/** Lee y valida los metadatos de un mensaje recibido. Lanza si no se puede confiar en él. */
export function readMessageMetadata(msg: ConsumeMessage): MessageMetadata {
  const { messageId, correlationId, appId } = msg.properties;
  const headers = (msg.properties.headers ?? {}) as Record<string, unknown>;

  if (typeof messageId !== 'string' || messageId.length === 0) {
    throw new InvalidMessageMetadataError('messageId');
  }
  if (!isServiceName(appId)) {
    throw new InvalidMessageMetadataError('producer');
  }

  const causationId = headers[MESSAGE_HEADERS.CAUSATION_ID];
  const occurredAt = headers[MESSAGE_HEADERS.OCCURRED_AT];
  const schemaVersion = Number(headers[MESSAGE_HEADERS.SCHEMA_VERSION] ?? 1);

  return {
    messageId,
    correlationId:
      typeof correlationId === 'string' && correlationId
        ? correlationId
        : messageId,
    producer: appId,
    occurredAt:
      typeof occurredAt === 'string' ? occurredAt : new Date().toISOString(),
    schemaVersion,
    ...(typeof causationId === 'string' && causationId ? { causationId } : {}),
  };
}
