import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import {
  EXCHANGES,
  NOTIFICATION_EVENTS,
  notificationCreatedSchema,
} from '@bookstore/contracts';
import { PushRegistry } from './push-registry.js';

/**
 * Cola propia de esta instancia (nombre único, exclusiva, se borra al
 * desconectar): con varios gateways, cada uno recibe TODOS los avisos y
 * entrega a sus conexiones. Es un fan-out, al revés de las colas de trabajo
 * de los servicios, donde las instancias se reparten los mensajes.
 *
 * El push es "mejor esfuerzo": si nadie está conectado o algo falla, el aviso
 * igual quedó guardado en la bandeja. Por eso no hay reintentos ni DLQ.
 */
export const PUSH_QUEUE = `gateway.push.${randomUUID()}`;

@Injectable()
export class PushConsumer {
  private readonly logger = new Logger(PushConsumer.name);

  constructor(private readonly registry: PushRegistry) {}

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: NOTIFICATION_EVENTS.CREATED,
    queue: PUSH_QUEUE,
    queueOptions: {
      durable: false,
      exclusive: true,
      autoDelete: true,
      // Un aviso que espera más de un minuto ya no es "en tiempo real".
      arguments: { 'x-message-ttl': 60_000 },
    },
  })
  handle(payload: unknown): void {
    const parsed = notificationCreatedSchema.safeParse(payload);
    if (!parsed.success) {
      this.logger.warn({ msg: 'notification.created inválido; se descarta' });
      return;
    }
    const delivered = this.registry.deliver(parsed.data);
    this.logger.debug({
      msg: 'Push entregado',
      notificationId: parsed.data.notification.id,
      delivered,
    });
  }
}
