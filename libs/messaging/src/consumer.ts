import { Injectable, type Logger } from '@nestjs/common';
import { AmqpConnection, Nack } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import type { z } from 'zod';
import type { MessageMetadata, MessageTrace } from '@bookstore/contracts';
import { readMessageMetadata } from './message-metadata.js';
import {
  recordConsumed,
  type ConsumeOutcome,
} from './telemetry/message-metrics.js';
import {
  RETRY_ATTEMPT_HEADER,
  decideOnFailure,
  deliveryOf,
  type Delivery,
} from './retry-policy.js';

/** Qué pasó con un mensaje cuyo handler falló, para las métricas. */
const failureOutcome = (result: Nack | undefined): ConsumeOutcome => {
  if (result === undefined) {
    return 'retry';
  }
  return result.requeue ? 'requeue' : 'dead-letter';
};

/** Para responder a un mensaje: misma cadena (correlationId) y este mensaje como causa. */
export const traceFrom = (meta: MessageMetadata): MessageTrace => ({
  correlationId: meta.correlationId,
  causationId: meta.messageId,
});

export type MessageHandler<T> = (
  data: T,
  meta: MessageMetadata,
  delivery: Delivery,
) => Promise<string>;

export interface ConsumeOptions<S extends z.ZodType> {
  logger: Logger;
  /** Cola que se está consumiendo: a ella vuelven los reintentos. */
  queue: string;
  message: ConsumeMessage;
  schema: S;
  payload: unknown;
  handler: MessageHandler<z.infer<S>>;
}

/**
 * Esqueleto común de un consumidor con ACK manual:
 * - metadatos o payload inválidos → DLQ directo (reintentar no lo arregla).
 * - el handler lanza (la BD o la pasarela no responden) → se copia el mensaje
 *   a una cola de espera (1 s, 5 s, 30 s) que lo devuelve a la cola original
 *   al vencer. Agotados los reintentos → DLQ.
 * - el handler termina → ack. Lo que devuelve (ej. "duplicate") queda en el log.
 */
@Injectable()
export class MessageConsumer {
  constructor(private readonly amqp: AmqpConnection) {}

  async consume<S extends z.ZodType>(
    options: ConsumeOptions<S>,
  ): Promise<Nack | undefined> {
    const { logger, message, schema, payload, handler } = options;
    const routingKey = message.fields.routingKey;
    let meta: MessageMetadata;
    try {
      meta = readMessageMetadata(message);
    } catch {
      logger.warn({ msg: 'Mensaje sin metadatos válidos → DLQ', routingKey });
      recordConsumed(options.queue, 'invalid');
      return new Nack(false);
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      logger.warn({
        msg: 'Mensaje inválido → DLQ',
        routingKey,
        messageId: meta.messageId,
      });
      recordConsumed(options.queue, 'invalid');
      return new Nack(false);
    }

    const delivery = deliveryOf(message);
    const context = {
      queue: options.queue,
      routingKey,
      messageId: meta.messageId,
      correlationId: meta.correlationId,
      attempt: delivery.attempt,
    };
    const startedAt = performance.now();
    const elapsed = () => (performance.now() - startedAt) / 1000;
    try {
      const outcome = await handler(parsed.data, meta, delivery);
      logger.log({ msg: 'Mensaje procesado', outcome, ...context });
      recordConsumed(options.queue, 'ok', elapsed());
      return undefined;
    } catch (error: unknown) {
      const result = await this.onFailure(options, delivery, context, error);
      recordConsumed(options.queue, failureOutcome(result), elapsed());
      return result;
    }
  }

  private async onFailure(
    { logger, queue, message }: ConsumeOptions<z.ZodType>,
    delivery: Delivery,
    context: Record<string, unknown>,
    error: unknown,
  ): Promise<Nack | undefined> {
    const decision = decideOnFailure(queue, delivery);
    if (decision.kind === 'dead-letter') {
      logger.error({
        msg: 'Reintentos agotados → DLQ',
        ...context,
        err: error,
      });
      return new Nack(false);
    }
    try {
      await this.amqp.publish('', decision.queue, message.content, {
        ...message.properties,
        headers: {
          ...message.properties.headers,
          [RETRY_ATTEMPT_HEADER]: decision.nextRetry,
        },
      });
      logger.warn({
        msg: 'Error procesando mensaje; se reintentará',
        retryInMs: decision.delayMs,
        ...context,
        err: error,
      });
      // El original se confirma: la copia vuelve sola a la cola tras la espera.
      return undefined;
    } catch (publishError: unknown) {
      logger.error({
        msg: 'No se pudo programar el reintento; se devuelve a la cola',
        ...context,
        err: publishError,
      });
      return new Nack(true);
    }
  }
}
