// Telemetría (OpenTelemetry). Se carga ANTES que Nest y las librerías que
// instrumenta, en la línea de comandos:
//
//   node --import ./telemetry/instrumentation.mjs dist/apps/orders/main.js
//
// Solo se activa si hay a dónde mandar datos:
//   - OTEL_EXPORTER_OTLP_ENDPOINT   → trazas por OTLP/HTTP (Jaeger en local)
//   - OTEL_METRICS_PORT             → métricas en http://<servicio>:<puerto>/metrics (Prometheus)
// Sin ninguna de las dos (por ejemplo en Railway) no carga nada: cero coste.
import { register } from 'node:module';

const tracesEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
const metricsPort = process.env.OTEL_METRICS_PORT;
const disabled = process.env.OTEL_SDK_DISABLED === 'true';

if (!disabled && (tracesEndpoint || metricsPort)) {
  // El proyecto es ESM: este hook deja que las instrumentaciones parcheen los
  // módulos importados con `import`, no solo los cargados con `require`.
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
  const { startTelemetry } = await import('./sdk.mjs');
  startTelemetry({
    serviceName:
      process.env.OTEL_SERVICE_NAME ?? process.env.APP ?? 'bookstore-service',
    tracesEndpoint,
    metricsPort: metricsPort ? Number(metricsPort) : undefined,
  });
}
