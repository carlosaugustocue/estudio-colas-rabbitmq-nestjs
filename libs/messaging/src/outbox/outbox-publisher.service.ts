import { Inject, Injectable } from '@nestjs/common';
import { Outbox } from '@nestjs/outbox';
import type {
  ExchangeName,
  MessageMetadata,
  ServiceName,
} from '@bookstore/contracts';
import { TransactionContext } from '@bookstore/common';
import {
  MESSAGING_SERVICE_NAME,
  type PublishContext,
} from '../event-publisher.service.js';
import { createMessageMetadata } from '../message-metadata.js';
import { captureTraceContext } from '../telemetry/trace-context.js';
import { DEFAULT_EXCHANGE, toOutboxMessage } from './outbox-message.js';

export class OutboxTransactionRequiredError extends Error {
  constructor(routingKey: string) {
    super(
      `El evento ${routingKey} debe publicarse dentro de unitOfWork.run(): ` +
        'si no, se guardaría sin el cambio que anuncia',
    );
    this.name = 'OutboxTransactionRequiredError';
  }
}

export interface OutboxPublishOptions {
  /** Clave de orden: los mensajes con la misma clave (p. ej. el id del pedido) salen en orden. */
  key?: string;
}

/**
 * Publica por el outbox: el mensaje se escribe en la base del servicio, en la
 * MISMA transacción que el cambio que anuncia (la de `unitOfWork.run()`).
 * Si la transacción se revierte, el mensaje desaparece con ella; si confirma,
 * el relay lo entrega a RabbitMQ aunque el broker esté caído en ese momento.
 *
 * Misma firma que `EventPublisher.publish`, así que los adaptadores de los
 * servicios solo cambian de clase.
 */
@Injectable()
export class OutboxPublisher {
  constructor(
    private readonly outbox: Outbox,
    private readonly transactions: TransactionContext,
    @Inject(MESSAGING_SERVICE_NAME) private readonly producer: ServiceName,
  ) {}

  async publish<T extends object>(
    exchange: ExchangeName,
    routingKey: string,
    payload: T,
    context: PublishContext,
    options: OutboxPublishOptions = {},
  ): Promise<MessageMetadata> {
    return this.enqueue(exchange, routingKey, payload, context, options);
  }

  /**
   * Temporizador por el outbox (ver `EventPublisher.publishDelayed`): el
   * plazo empieza a contar cuando el relay lo entrega, normalmente al instante.
   */
  async publishDelayed<T extends object>(
    timerQueue: string,
    payload: T,
    delayMs: number,
    context: PublishContext,
    options: OutboxPublishOptions = {},
  ): Promise<MessageMetadata> {
    return this.enqueue(DEFAULT_EXCHANGE, timerQueue, payload, context, {
      ...options,
      expirationMs: delayMs,
    });
  }

  private async enqueue<T extends object>(
    exchange: ExchangeName | typeof DEFAULT_EXCHANGE,
    routingKey: string,
    payload: T,
    context: PublishContext,
    options: OutboxPublishOptions & { expirationMs?: number },
  ): Promise<MessageMetadata> {
    const tx = this.transactions.current;
    if (!tx) {
      throw new OutboxTransactionRequiredError(routingKey);
    }
    const metadata = createMessageMetadata({
      producer: this.producer,
      ...context,
    });
    await this.outbox.add(tx, [
      toOutboxMessage({
        exchange,
        routingKey,
        payload,
        metadata,
        traceContext: captureTraceContext(),
        ...options,
      }),
    ]);
    // Al confirmar, despierta al relay: el mensaje sale ya, sin esperar al sondeo.
    this.transactions.afterCommit(() => this.outbox.notify());
    return metadata;
  }
}
