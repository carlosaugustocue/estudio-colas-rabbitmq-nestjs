import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { AmqplibInstrumentation } from '@opentelemetry/instrumentation-amqplib';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';

/** Rutas que se consultan cada pocos segundos: no aportan nada a las trazas. */
const NOISY_PATHS = ['/health', '/api/health', '/metrics', '/api/docs'];

const isNoisy = (url = '') => NOISY_PATHS.some((path) => url.startsWith(path));

/**
 * Lo que se instrumenta, a propósito y no "todo":
 *   - http + express: peticiones que entran a cada servicio.
 *   - undici: llamadas salientes con fetch (payments → pasarela, y el webhook
 *     de la pasarela → payments). El módulo http no las ve.
 *   - amqplib: cada publish y cada consume de RabbitMQ. Propaga la traza en la
 *     cabecera `traceparent` del mensaje, así un pedido se sigue de servicio
 *     en servicio.
 *   - pg: cada consulta SQL (Drizzle usa node-postgres por debajo).
 *   - ioredis: límite de peticiones y salud del gateway.
 *   - pino: añade trace_id y span_id a cada línea de log.
 *   - runtime-node: métricas del proceso (retraso del event loop, memoria).
 */
function instrumentations() {
  return [
    new HttpInstrumentation({
      ignoreIncomingRequestHook: (request) => isNoisy(request.url),
    }),
    new ExpressInstrumentation(),
    new UndiciInstrumentation(),
    new PgInstrumentation({ enhancedDatabaseReporting: false }),
    new AmqplibInstrumentation(),
    new IORedisInstrumentation(),
    new PinoInstrumentation(),
    new RuntimeNodeInstrumentation(),
  ];
}

export function startTelemetry({ serviceName, tracesEndpoint, metricsPort }) {
  const sdk = new NodeSDK({
    serviceName,
    // Sin endpoint, no se exportan trazas (pero la propagación sigue activa).
    ...(tracesEndpoint
      ? { traceExporter: new OTLPTraceExporter() }
      : { spanProcessors: [] }),
    metricReaders: metricsPort
      ? // 0.0.0.0 para que Prometheus llegue desde otro contenedor (el valor
        // por defecto es localhost). Con '::' arma una URL base inválida
        // (http://:::9464/) y responde 400 a todo.
        [new PrometheusExporter({ port: metricsPort, host: '0.0.0.0' })]
      : [],
    instrumentations: instrumentations(),
  });
  sdk.start();

  // Vaciar lo pendiente si el proceso termina solo. No se escuchan SIGTERM ni
  // SIGINT: esas señales las maneja Nest (enableShutdownHooks), y un segundo
  // oyente cambiaría cómo sale el proceso. Al apagar se pierden, como mucho,
  // las trazas de los últimos segundos.
  process.once('beforeExit', () => {
    sdk.shutdown().catch(() => undefined);
  });
}
