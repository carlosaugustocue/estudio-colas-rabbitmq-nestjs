import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  context,
  propagation,
  ROOT_CONTEXT,
  trace,
  TraceFlags,
} from '@opentelemetry/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captureTraceContext, restoreTraceContext } from './trace-context.js';
import {
  fromOutboxMessage,
  OUTBOX_HEADERS,
  toOutboxMessage,
} from '../outbox/outbox-message.js';

const spanContext = {
  traceId: '0af7651916cd43dd8448eb211c80319c',
  spanId: 'b7ad6b7169203331',
  traceFlags: TraceFlags.SAMPLED,
};

describe('contexto de traza a través del outbox', () => {
  beforeAll(() => {
    context.setGlobalContextManager(
      new AsyncLocalStorageContextManager().enable(),
    );
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  });

  afterAll(() => {
    context.disable();
    propagation.disable();
  });

  it('sin traza activa no guarda nada', () => {
    expect(captureTraceContext()).toBeUndefined();
  });

  it('captura la traza activa y la restaura con el mismo traceId', () => {
    const active = trace.setSpanContext(ROOT_CONTEXT, spanContext);
    const saved = context.with(active, () => captureTraceContext());
    expect(saved).toContain(spanContext.traceId);

    const restored = trace.getSpanContext(restoreTraceContext(saved));
    expect(restored).toMatchObject({
      traceId: spanContext.traceId,
      spanId: spanContext.spanId,
      isRemote: true,
    });
  });

  it('un valor dañado no rompe la entrega: solo se pierde la traza', () => {
    expect(
      trace.getSpanContext(restoreTraceContext('{no es json')),
    ).toBeUndefined();
  });

  it('viaja en las cabeceras de la fila del outbox', () => {
    const active = trace.setSpanContext(ROOT_CONTEXT, spanContext);
    const traceContext = context.with(active, () => captureTraceContext());
    const row = toOutboxMessage({
      exchange: 'bookstore.events',
      routingKey: 'order.created',
      payload: { orderId: 'o-1' },
      metadata: {
        messageId: 'm-1',
        correlationId: 'c-1',
        producer: 'orders',
        occurredAt: '2026-12-13T00:00:00.000Z',
        schemaVersion: 1,
      },
      traceContext,
    });
    expect(row.headers?.[OUTBOX_HEADERS.TRACE_CONTEXT]).toBe(traceContext);
    const decoded = fromOutboxMessage({
      ...row,
      attempts: 0,
      createdAt: new Date(),
    } as unknown as Parameters<typeof fromOutboxMessage>[0]);
    expect(decoded.traceContext).toBe(traceContext);
  });
});
