import { metrics } from '@opentelemetry/api';

/**
 * Métricas de consumo de mensajes (Prometheus las expone como
 * bookstore_messages_consumed_total y bookstore_message_processing_duration_seconds).
 * Sin el SDK cargado, la API es un no-op.
 */
export type ConsumeOutcome =
  'ok' | 'retry' | 'dead-letter' | 'invalid' | 'requeue';

const meter = metrics.getMeter('@bookstore/messaging');

const consumed = meter.createCounter('bookstore.messages.consumed', {
  description: 'Mensajes recibidos por cola y resultado',
});

const duration = meter.createHistogram(
  'bookstore.message.processing.duration',
  {
    description: 'Tiempo del handler de cada mensaje',
    unit: 's',
    advice: {
      explicitBucketBoundaries: [
        0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5,
      ],
    },
  },
);

export function recordConsumed(
  queue: string,
  outcome: ConsumeOutcome,
  seconds?: number,
): void {
  consumed.add(1, { queue, outcome });
  if (seconds !== undefined) {
    duration.record(seconds, { queue, outcome });
  }
}
