import { Injectable } from '@nestjs/common';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import {
  NonRetryableMessageError,
  OutboxTransport,
  type OutboxMessage,
} from '@nestjs/outbox';
import { MessageNotPublishedError } from '../event-publisher.service.js';
import { withRestoredTrace } from '../telemetry/trace-context.js';
import { toPublishOptions } from '../message-metadata.js';
import {
  MalformedOutboxMessageError,
  fromOutboxMessage,
} from './outbox-message.js';

/**
 * Lo que usa el relay del outbox para entregar a RabbitMQ. El canal es de
 * confirmación: `publish` resuelve cuando el broker aceptó el mensaje, y solo
 * entonces el outbox lo da por enviado. Si falla, el relay reintenta con
 * espera creciente; si RabbitMQ lo aceptó pero el relay no se enteró, el
 * mensaje sale dos veces con el mismo messageId y el consumidor descarta el
 * duplicado.
 */
@Injectable()
export class RabbitOutboxTransport extends OutboxTransport {
  constructor(private readonly amqp: AmqpConnection) {
    super();
  }

  async publish(message: OutboxMessage): Promise<void> {
    let decoded: ReturnType<typeof fromOutboxMessage>;
    try {
      decoded = fromOutboxMessage(message);
    } catch (error: unknown) {
      if (error instanceof MalformedOutboxMessageError) {
        // Reintentar no lo arregla: a la cola de mensajes muertos del outbox.
        throw new NonRetryableMessageError(error.message, { cause: error });
      }
      throw error;
    }
    const {
      exchange,
      routingKey,
      payload,
      metadata,
      expiration,
      traceContext,
    } = decoded;
    // Continúa la traza de quien guardó el mensaje (la petición o el consumo
    // que lo produjo): la publicación cuelga de ella, no de una traza nueva.
    const accepted = await withRestoredTrace(
      traceContext,
      `outbox relay ${routingKey}`,
      {
        'messaging.destination.name': exchange,
        'messaging.rabbitmq.destination.routing_key': routingKey,
        'messaging.message.id': metadata.messageId,
      },
      () =>
        this.amqp.publish(exchange, routingKey, payload, {
          ...toPublishOptions(metadata),
          ...(expiration === undefined ? {} : { expiration }),
        }),
    );
    if (!accepted) {
      throw new MessageNotPublishedError(exchange, routingKey);
    }
  }
}
