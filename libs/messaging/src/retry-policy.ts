import type { ConsumeMessage } from 'amqplib';

/**
 * Espera antes de cada reintento. Tras el último, el mensaje va a la DLQ:
 * 4 intentos en total repartidos en ~36 s, suficiente para un corte breve
 * de una base de datos o de la pasarela de pagos.
 */
export const RETRY_DELAYS_MS = [1_000, 5_000, 30_000] as const;

/** Header con el número de reintentos que lleva el mensaje (0 en la primera entrega). */
export const RETRY_ATTEMPT_HEADER = 'x-retry-attempt';

const label = (ms: number): string =>
  ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`;

/** "orders.saga" + 5000 → "orders.saga.retry.5s" (empieza por el servicio, como exige su usuario). */
export const retryQueueName = (queue: string, delayMs: number): string =>
  `${queue}.retry.${label(delayMs)}`;

export interface Delivery {
  /** 1 en la primera entrega, 2 en el primer reintento… */
  attempt: number;
  /** Si este intento falla, el mensaje va a la DLQ: el handler puede decidir un fallo definitivo. */
  isFinalAttempt: boolean;
}

export function deliveryOf(
  msg: ConsumeMessage,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Delivery {
  const raw: unknown = msg.properties.headers?.[RETRY_ATTEMPT_HEADER];
  const retries =
    typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : 0;
  return {
    attempt: retries + 1,
    isFinalAttempt: retries >= delays.length,
  };
}

export type FailureDecision =
  | { kind: 'retry'; queue: string; delayMs: number; nextRetry: number }
  | { kind: 'dead-letter' };

/** Qué hacer con un mensaje cuyo handler falló. */
export function decideOnFailure(
  queue: string,
  delivery: Delivery,
  delays: readonly number[] = RETRY_DELAYS_MS,
): FailureDecision {
  const retriesSoFar = delivery.attempt - 1;
  const delayMs = delays[retriesSoFar];
  if (delayMs === undefined) {
    return { kind: 'dead-letter' };
  }
  return {
    kind: 'retry',
    queue: retryQueueName(queue, delayMs),
    delayMs,
    nextRetry: retriesSoFar + 1,
  };
}

/**
 * Argumentos de una cola de espera: sin consumidores; cada mensaje vence a
 * los `delayMs` y RabbitMQ lo devuelve (dead-letter) a la cola original por
 * el exchange por defecto. Todos los mensajes de la cola tienen el mismo
 * TTL, así que vencen en orden y ninguno bloquea a otro.
 */
export const retryQueueArguments = (queue: string, delayMs: number) => ({
  'x-queue-type': 'classic',
  'x-message-ttl': delayMs,
  'x-dead-letter-exchange': '',
  'x-dead-letter-routing-key': queue,
});

/**
 * Nombre de una cola de temporizadores con un plazo fijo. RabbitMQ solo vence
 * mensajes desde la cabeza de la cola: si en una misma cola conviven plazos
 * distintos (por ejemplo, al cambiar el plazo en la configuración), los cortos
 * quedan atrapados detrás de los largos. Con una cola por plazo, todos sus
 * mensajes tienen el mismo TTL y vencen en orden.
 */
export const timerQueueName = (base: string, delayMs: number): string =>
  `${base}.${Math.round(delayMs)}ms`;
