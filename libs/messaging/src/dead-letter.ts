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
 * entregas. Los reintentos con espera los programa MessageConsumer (colas
 * `.retry.*`); el límite de entregas es la red de seguridad para lo que
 * vuelve a la cola sin pasar por él (un servicio que se cae a mitad de un
 * mensaje): un "mensaje veneno" que tumba al consumidor acaba en la DLQ en
 * vez de bloquear la cola para siempre.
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
