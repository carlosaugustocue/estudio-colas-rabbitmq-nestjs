import { Inject, Injectable, Logger } from '@nestjs/common';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import type {
  ExchangeName,
  MessageMetadata,
  ServiceName,
} from '@bookstore/contracts';
import { createMessageMetadata, toPublishOptions } from './message-metadata.js';

export const MESSAGING_SERVICE_NAME = Symbol('MESSAGING_SERVICE_NAME');

export interface PublishContext {
  schemaVersion: number;
  correlationId?: string;
  causationId?: string;
}

export class MessageNotPublishedError extends Error {
  constructor(exchange: string, routingKey: string) {
    super(`RabbitMQ no aceptó el mensaje ${exchange} → ${routingKey}`);
    this.name = 'MessageNotPublishedError';
  }
}

/** Publica mensajes con metadatos completos (messageId, correlationId, productor, versión). */
@Injectable()
export class EventPublisher {
  private readonly logger = new Logger(EventPublisher.name);

  constructor(
    private readonly amqp: AmqpConnection,
    @Inject(MESSAGING_SERVICE_NAME) private readonly producer: ServiceName,
  ) {}

  async publish<T extends object>(
    exchange: ExchangeName,
    routingKey: string,
    payload: T,
    context: PublishContext,
  ): Promise<MessageMetadata> {
    const metadata = createMessageMetadata({
      producer: this.producer,
      ...context,
    });
    const accepted = await this.amqp.publish(
      exchange,
      routingKey,
      payload,
      toPublishOptions(metadata),
    );

    if (!accepted) {
      throw new MessageNotPublishedError(exchange, routingKey);
    }

    this.logger.debug({
      msg: 'Mensaje publicado',
      exchange,
      routingKey,
      messageId: metadata.messageId,
      correlationId: metadata.correlationId,
    });
    return metadata;
  }

  /**
   * Temporizador: deja el mensaje en una cola de espera (`timerQueue`, sin
   * consumidores) con caducidad `delayMs`. Al vencer, RabbitMQ lo pasa a la
   * cola destino configurada en la cola de espera (dead-lettering), que sí
   * se consume. Así se programan plazos sin un plugin de mensajes retrasados.
   * Todos los mensajes de una misma cola de espera deben usar el mismo
   * retraso: RabbitMQ solo caduca los mensajes que están al frente.
   */
  async publishDelayed<T extends object>(
    timerQueue: string,
    payload: T,
    delayMs: number,
    context: PublishContext,
  ): Promise<MessageMetadata> {
    const metadata = createMessageMetadata({
      producer: this.producer,
      ...context,
    });
    const accepted = await this.amqp.publish('', timerQueue, payload, {
      ...toPublishOptions(metadata),
      expiration: String(Math.max(0, Math.round(delayMs))),
    });
    if (!accepted) {
      throw new MessageNotPublishedError('(default)', timerQueue);
    }
    return metadata;
  }
}
