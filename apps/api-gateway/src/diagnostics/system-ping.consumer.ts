import { Injectable, Logger } from '@nestjs/common';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  SYSTEM_EVENTS,
  systemPingSchema,
} from '@bookstore/contracts';
import { readMessageMetadata, withDeadLetter } from '@bookstore/messaging';

export const SYSTEM_PING_QUEUE = 'gateway.system-ping';

/**
 * Consume el evento de diagnóstico. Un mensaje inválido no se reintenta (no
 * se va a arreglar solo): se rechaza sin requeue y termina en la DLQ.
 */
@Injectable()
export class SystemPingConsumer {
  private readonly logger = new Logger(SystemPingConsumer.name);

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: SYSTEM_EVENTS.PING,
    queue: SYSTEM_PING_QUEUE,
    queueOptions: withDeadLetter(SYSTEM_PING_QUEUE),
  })
  handle(payload: unknown, amqpMsg: ConsumeMessage): Nack | undefined {
    const parsed = systemPingSchema.safeParse(payload);
    if (!parsed.success) {
      this.logger.warn({
        msg: 'system.ping inválido → DLQ',
        issues: parsed.error.issues.length,
      });
      return new Nack(false);
    }

    const meta = readMessageMetadata(amqpMsg);
    this.logger.log({
      msg: 'system.ping recibido',
      text: parsed.data.message,
      messageId: meta.messageId,
      correlationId: meta.correlationId,
      latencyMs: Date.now() - new Date(parsed.data.sentAt).getTime(),
    });
    return undefined;
  }
}
