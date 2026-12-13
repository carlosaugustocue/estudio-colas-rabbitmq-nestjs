import { randomUUID } from 'node:crypto';
import type {
  CheckoutConfig,
  MessageTrace,
  PaymentProviderName,
} from '@bookstore/contracts';
import {
  GatewayUnavailableError,
  type ChargeLookup,
  type ChargeRequest,
  type ChargeResult,
  type PaymentProvider,
  type PaymentProviderRegistry,
  type RefundLookup,
  type RefundRequest,
  type RefundResult,
  type WebhookVerification,
} from '../payment-provider.js';
import {
  GATEWAY_UNAVAILABLE,
  type ChargeOutcome,
  type NewPayment,
  type PaymentRecord,
  type PaymentsEventsPublisher,
  type PaymentsRepository,
  type RefundOutcome,
  type ResultOutcome,
} from '../ports.js';

interface Row extends PaymentRecord {
  updatedAt: Date;
}

/** Repositorio en memoria con las mismas reglas que el de Postgres, solo para tests. */
export class InMemoryPayments implements PaymentsRepository {
  readonly rows = new Map<string, Row>();
  readonly inbox = new Set<string>();
  now = () => new Date();

  async findOrCreate(p: NewPayment): Promise<PaymentRecord> {
    const existing = await this.findByOrder(p.orderId);
    if (existing) return existing;
    const row: Row = {
      ...p,
      id: randomUUID(),
      status: 'PENDING',
      providerChargeId: null,
      failureCode: null,
      refundId: null,
      updatedAt: this.now(),
    };
    this.rows.set(row.id, row);
    return row;
  }

  async findByOrder(orderId: string): Promise<PaymentRecord | null> {
    return [...this.rows.values()].find((r) => r.orderId === orderId) ?? null;
  }

  async markProcessing(id: string, chargeId: string | null): Promise<void> {
    this.update(id, ['PENDING'], {
      status: 'PROCESSING',
      providerChargeId: chargeId,
    });
  }

  async markFailed(
    id: string,
    failureCode: string,
  ): Promise<PaymentRecord | null> {
    return this.update(id, ['PENDING'], { status: 'FAILED', failureCode });
  }

  async applyChargeOutcome(o: ChargeOutcome): Promise<ResultOutcome> {
    if (!this.claim(o.eventId)) return { kind: 'duplicate' };
    const row = this.rows.get(o.paymentId);
    if (!row) return { kind: 'unknown' };
    if (row.amountCents !== o.amountCents) return { kind: 'amount-mismatch' };
    const gaveUp =
      row.status === 'FAILED' &&
      row.failureCode === GATEWAY_UNAVAILABLE &&
      o.succeeded;
    if (!['PENDING', 'PROCESSING'].includes(row.status) && !gaveUp) {
      return { kind: 'already-final' };
    }
    const payment = this.set(row, {
      status: o.succeeded ? 'SUCCEEDED' : 'FAILED',
      providerChargeId: o.chargeId,
      failureCode: o.succeeded ? null : o.failureCode,
    });
    return { kind: 'applied', payment };
  }

  async claimRefund(id: string): Promise<PaymentRecord | null> {
    return this.update(id, ['SUCCEEDED'], { status: 'REFUND_PENDING' });
  }

  async releaseRefundClaim(id: string): Promise<void> {
    this.update(id, ['REFUND_PENDING'], { status: 'SUCCEEDED' });
  }

  async setRefundId(id: string, refundId: string): Promise<void> {
    this.update(id, ['REFUND_PENDING'], { refundId });
  }

  async applyRefundOutcome(o: RefundOutcome): Promise<ResultOutcome> {
    if (!this.claim(o.eventId)) return { kind: 'duplicate' };
    const row = this.rows.get(o.paymentId);
    if (!row) return { kind: 'unknown' };
    if (row.status !== 'REFUND_PENDING') return { kind: 'already-final' };
    const payment = this.set(row, {
      status: o.succeeded ? 'REFUNDED' : 'REFUND_FAILED',
      failureCode: o.succeeded ? row.failureCode : o.reason,
    });
    return { kind: 'applied', payment };
  }

  async findStale(olderThan: Date): Promise<PaymentRecord[]> {
    return [...this.rows.values()].filter(
      (r) =>
        ['PROCESSING', 'REFUND_PENDING'].includes(r.status) &&
        r.updatedAt < olderThan,
    );
  }

  async purgeInbox(): Promise<number> {
    const n = this.inbox.size;
    this.inbox.clear();
    return n;
  }

  private claim(eventId: string): boolean {
    if (this.inbox.has(eventId)) return false;
    this.inbox.add(eventId);
    return true;
  }

  private update(
    id: string,
    from: string[],
    changes: Partial<PaymentRecord>,
  ): PaymentRecord | null {
    const row = this.rows.get(id);
    if (!row || !from.includes(row.status)) return null;
    return this.set(row, changes);
  }

  private set(row: Row, changes: Partial<PaymentRecord>): PaymentRecord {
    const next: Row = { ...row, ...changes, updatedAt: this.now() };
    this.rows.set(row.id, next);
    return next;
  }
}

type Programmed<T> = T | 'unavailable';

/** Pasarela programable: responde lo que el test indique y recuerda lo que le pidieron. */
export class FakeProvider implements PaymentProvider {
  nextCharge: Programmed<ChargeResult> = { kind: 'pending', chargeId: 'ch_1' };
  nextRefund: Programmed<RefundResult> = { kind: 'pending', refundId: 're_1' };
  chargeLookup: ChargeLookup = { status: 'pending' };
  refundLookup: RefundLookup = { status: 'pending' };
  readonly charges: ChargeRequest[] = [];
  readonly refunds: RefundRequest[] = [];

  constructor(readonly name: PaymentProviderName = 'simulator') {}

  async createCharge(request: ChargeRequest): Promise<ChargeResult> {
    this.charges.push(request);
    return this.answer(this.nextCharge);
  }

  async getCharge(): Promise<ChargeLookup> {
    return this.chargeLookup;
  }

  async refund(request: RefundRequest): Promise<RefundResult> {
    this.refunds.push(request);
    return this.answer(this.nextRefund);
  }

  async getRefund(): Promise<RefundLookup> {
    return this.refundLookup;
  }

  parseWebhook(): WebhookVerification {
    return { kind: 'valid', notifications: [] };
  }

  async checkoutConfig(): Promise<CheckoutConfig> {
    return {
      provider: this.name,
      publicKey: null,
      tokenizationUrl: null,
      currency: 'COP',
      acceptance: null,
    };
  }

  private answer<T>(value: Programmed<T>): T {
    if (value === 'unavailable') throw new GatewayUnavailableError('timeout');
    return value;
  }
}

export class FakeRegistry implements PaymentProviderRegistry {
  constructor(
    readonly active: PaymentProvider,
    private readonly others: PaymentProvider[] = [],
  ) {}

  get(name: PaymentProviderName): PaymentProvider | null {
    return [this.active, ...this.others].find((p) => p.name === name) ?? null;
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
