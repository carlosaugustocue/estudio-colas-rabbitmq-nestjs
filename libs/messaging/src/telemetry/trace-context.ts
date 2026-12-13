import {
  context,
  propagation,
  SpanKind,
  trace,
  type Context,
} from '@opentelemetry/api';

/**
 * Contexto de traza que viaja con un mensaje del outbox. El evento se guarda
 * dentro de la petición (con su traza activa) pero el relay lo publica después,
 * en otro contexto: sin esto, la traza se cortaría en la base de datos.
 *
 * Sin el SDK de OpenTelemetry cargado, la API es un no-op: no se guarda nada.
 */
export const TRACE_CONTEXT_HEADER = 'x-trace-context';

const tracer = trace.getTracer('@bookstore/messaging');

/** La traza activa, serializada (W3C traceparent/tracestate), o nada. */
export function captureTraceContext(): string | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return Object.keys(carrier).length > 0 ? JSON.stringify(carrier) : undefined;
}

/** Lo inverso; un valor dañado no rompe la entrega, solo pierde la traza. */
export function restoreTraceContext(serialized: string | undefined): Context {
  if (!serialized) {
    return context.active();
  }
  try {
    const carrier = JSON.parse(serialized) as Record<string, string>;
    return propagation.extract(context.active(), carrier);
  } catch {
    return context.active();
  }
}

/**
 * Ejecuta `work` como continuación de la traza guardada, dentro de un span
 * "relay" que muestra cuánto esperó el mensaje en el outbox.
 */
export function withRestoredTrace<T>(
  serialized: string | undefined,
  name: string,
  attributes: Record<string, string>,
  work: () => Promise<T>,
): Promise<T> {
  const parent = restoreTraceContext(serialized);
  return tracer.startActiveSpan(
    name,
    { kind: SpanKind.INTERNAL, attributes },
    parent,
    async (span) => {
      try {
        return await work();
      } catch (error: unknown) {
        span.recordException(error as Error);
        span.setStatus({ code: 2 });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}
