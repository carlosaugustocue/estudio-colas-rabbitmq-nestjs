import { randomUUID } from 'node:crypto';
import type { MessageTrace } from '@bookstore/contracts';
import {
  GatewayUnavailableError,
  type ChargeAttempt,
  type GatewayResult,
  type GatewayResultOutcome,
  type NewPayment,
  type PaymentGateway,
  type PaymentRecord,
  type PaymentsEventsPublisher,
  type PaymentsRepository,
} from '../ports.js';

/** Repositorio en memoria con las mismas reglas que el de Postgres, solo para tests. */
export class InMemoryPayments implements PaymentsRepository {
  readonly rows = new Map<string, PaymentRecord>();
  readonly processedEvents = new Set<string>();

  async findOrCreate(p: NewPayment): Promise<PaymentRecord> {
    const existing = [...this.rows.values()].find(
      (r) => r.orderId === p.orderId,
    );
    if (existing) return existing;
    const row: PaymentRecord = {
      ...p,
      id: randomUUID(),
      status: 'PENDING',
      providerChargeId: null,
      failureCode: null,
    };
    this.rows.set(row.id, row);
    return row;
  }

  async markProcessing(id: string, chargeId: string): Promise<void> {
    const row = this.rows.get(id);
    if (row?.status === 'PENDING') {
      this.rows.set(id, {
        ...row,
        status: 'PROCESSING',
        providerChargeId: chargeId,
      });
    }
  }

  async markFailed(
    id: string,
    failureCode: string,
  ): Promise<PaymentRecord | null> {
    const row = this.rows.get(id);
    if (row?.status !== 'PENDING') return null;
    const next: PaymentRecord = { ...row, status: 'FAILED', failureCode };
    this.rows.set(id, next);
    return next;
  }

  async applyGatewayResult(r: GatewayResult): Promise<GatewayResultOutcome> {
    if (this.processedEvents.has(r.eventId)) return { kind: 'duplicate' };
    this.processedEvents.add(r.eventId);
    const row = this.rows.get(r.paymentId);
    if (!row) return { kind: 'unknown' };
    if (row.amountCents !== r.amountCents) return { kind: 'amount-mismatch' };
    if (row.status === 'SUCCEEDED' || row.status === 'FAILED') {
      return { kind: 'already-final' };
    }
    const payment: PaymentRecord = {
      ...row,
      status: r.succeeded ? 'SUCCEEDED' : 'FAILED',
      providerChargeId: r.chargeId,
      failureCode: r.failureCode,
    };
    this.rows.set(row.id, payment);
    return { kind: 'applied', payment };
  }
}

/** Pasarela programable: responde lo que el test indique. */
export class FakeGateway implements PaymentGateway {
  next: ChargeAttempt | 'unavailable' = {
    kind: 'accepted',
    chargeId: 'ch_test',
  };
  readonly requests: { paymentId: string; token: string }[] = [];

  async createCharge(request: {
    paymentId: string;
    token: string;
  }): Promise<ChargeAttempt> {
    this.requests.push({ paymentId: request.paymentId, token: request.token });
    if (this.next === 'unavailable') {
      throw new GatewayUnavailableError('timeout');
    }
    return this.next;
  }
}

export class RecordingPaymentEvents implements PaymentsEventsPublisher {
  readonly published: {
    event: string;
    payload: object;
    trace: MessageTrace;
  }[] = [];

  async publish(
    event: string,
    payload: object,
    trace: MessageTrace,
  ): Promise<void> {
    this.published.push({ event, payload, trace });
  }

  names(): string[] {
    return this.published.map((p) => p.event);
  }
}
