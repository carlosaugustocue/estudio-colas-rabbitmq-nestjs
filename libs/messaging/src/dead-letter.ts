import { EXCHANGES } from '@bookstore/contracts';

export const deadLetterQueueName = (queue: string): string => `${queue}.dlq`;

export interface DeadLetterQueueOptions {
  durable: true;
  deadLetterExchange: string;
  deadLetterRoutingKey: string;
}

/**
 * Opciones de una cola cuyos mensajes rechazados (nack sin requeue) van al
 * DLX con el nombre de la cola como routing key. Así cada cola tiene su
 * propia DLQ aunque varias escuchen el mismo evento.
 */
export function withDeadLetter(queue: string): DeadLetterQueueOptions {
  return {
    durable: true,
    deadLetterExchange: EXCHANGES.DEAD_LETTER,
    deadLetterRoutingKey: queue,
  };
}

export const DEFAULT_DELIVERY_LIMIT = 5;

export interface QuorumQueueOptions extends DeadLetterQueueOptions {
  arguments: { 'x-queue-type': 'quorum'; 'x-delivery-limit': number };
}

/**
 * Cola quorum (replicada, la recomendada en RabbitMQ 4) con DLQ y límite de
 * entregas. Un error pasajero (la BD se cayó un momento) se devuelve a la
 * cola con requeue y se vuelve a intentar; un mensaje que falla siempre
 * ("mensaje veneno") se manda a la DLQ al llegar al límite, en vez de
 * bloquear la cola para siempre.
 *
 * El reintento es inmediato: la espera progresiva (backoff) llega en la fase 4.
 */
export function quorumQueueWithDeadLetter(
  queue: string,
  deliveryLimit = DEFAULT_DELIVERY_LIMIT,
): QuorumQueueOptions {
  return {
    ...withDeadLetter(queue),
    arguments: {
      'x-queue-type': 'quorum',
      'x-delivery-limit': deliveryLimit,
    },
  };
}
