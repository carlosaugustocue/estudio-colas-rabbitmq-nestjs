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
