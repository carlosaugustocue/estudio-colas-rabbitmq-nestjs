import type { Logger } from '@nestjs/common';
import { Nack } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import type { z } from 'zod';
import type { MessageMetadata, MessageTrace } from '@bookstore/contracts';
import { readMessageMetadata } from './message-metadata.js';

/** Para responder a un mensaje: misma cadena (correlationId) y este mensaje como causa. */
export const traceFrom = (meta: MessageMetadata): MessageTrace => ({
  correlationId: meta.correlationId,
  causationId: meta.messageId,
});

/**
 * Esqueleto común de un consumidor con ACK manual:
 * - metadatos o payload inválidos → Nack sin requeue → DLQ (reintentar no lo arregla).
 * - el handler lanza (ej. la BD no responde) → Nack con requeue; la cola quorum
 *   lo manda a la DLQ si falla demasiadas veces.
 * - el handler termina → ack. Lo que devuelve (ej. "duplicate") queda en el log.
 */
export async function consumeMessage<S extends z.ZodType>(
  logger: Logger,
  amqpMsg: ConsumeMessage,
  schema: S,
  payload: unknown,
  handler: (data: z.infer<S>, meta: MessageMetadata) => Promise<string>,
): Promise<Nack | undefined> {
  const routingKey = amqpMsg.fields.routingKey;
  let meta: MessageMetadata;
  try {
    meta = readMessageMetadata(amqpMsg);
  } catch {
    logger.warn({ msg: 'Mensaje sin metadatos válidos → DLQ', routingKey });
    return new Nack(false);
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    logger.warn({
      msg: 'Mensaje inválido → DLQ',
      routingKey,
      messageId: meta.messageId,
    });
    return new Nack(false);
  }

  try {
    const outcome = await handler(parsed.data, meta);
    logger.log({
      msg: 'Mensaje procesado',
      routingKey,
      outcome,
      messageId: meta.messageId,
      correlationId: meta.correlationId,
      redelivered: amqpMsg.fields.redelivered,
    });
    return undefined;
  } catch (error: unknown) {
    logger.error({
      msg: 'Error procesando mensaje; se reintentará',
      routingKey,
      messageId: meta.messageId,
      correlationId: meta.correlationId,
      err: error,
    });
    return new Nack(true);
  }
}
