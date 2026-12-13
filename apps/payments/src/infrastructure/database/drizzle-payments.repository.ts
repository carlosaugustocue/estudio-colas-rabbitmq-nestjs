import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, lt } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { TransactionContext } from '@bookstore/common';
import {
  GATEWAY_UNAVAILABLE,
  type ChargeOutcome,
  type NewPayment,
  type PaymentRecord,
  type PaymentStatus,
  type PaymentsRepository,
  type RefundOutcome,
  type ResultOutcome,
} from '../../domain/ports.js';
import * as schema from './schema.js';

const { payments, processedMessages } = schema;

/** Inbox de las notificaciones de la pasarela (webhooks, respuestas directas, conciliación). */
const GATEWAY_CONSUMER = 'payments.gateway-notifications';

type PaymentRow = typeof payments.$inferSelect;
type Tx = Parameters<
  Parameters<NodePgDatabase<typeof schema>['transaction']>[0]
>[0];

const toRecord = (row: PaymentRow): PaymentRecord => ({
  id: row.id,
  orderId: row.orderId,
  customerId: row.customerId,
  provider: row.provider,
  amountCents: row.amountCents,
  currency: row.currency,
  status: row.status,
  providerChargeId: row.providerChargeId,
  failureCode: row.failureCode,
  refundId: row.refundId,
  correlationId: row.correlationId,
});

@Injectable()
export class DrizzlePaymentsRepository implements PaymentsRepository {
  constructor(private readonly transactions: TransactionContext) {}

  /** La transacción de la unidad de trabajo en curso, o la base si no hay. */
  private get db(): NodePgDatabase<typeof schema> {
    return this.transactions.db as unknown as NodePgDatabase<typeof schema>;
  }

  async findOrCreate(payment: NewPayment): Promise<PaymentRecord> {
    // El índice único por pedido resuelve también las carreras entre dos entregas del mismo comando.
    const [created] = await this.db
      .insert(payments)
      .values(payment)
      .onConflictDoNothing({ target: payments.orderId })
      .returning();
    if (created) {
      return toRecord(created);
    }
    const existing = await this.findByOrder(payment.orderId);
    if (!existing) {
      throw new Error(`Pago del pedido ${payment.orderId} no encontrado`);
    }
    return existing;
  }

  async findByOrder(orderId: string): Promise<PaymentRecord | null> {
    const [row] = await this.db
      .select()
      .from(payments)
      .where(eq(payments.orderId, orderId));
    return row ? toRecord(row) : null;
  }

  async markProcessing(id: string, chargeId: string | null): Promise<void> {
    await this.move(id, ['PENDING'], {
      status: 'PROCESSING',
      providerChargeId: chargeId,
    });
  }

  markFailed(id: string, failureCode: string): Promise<PaymentRecord | null> {
    return this.move(id, ['PENDING'], { status: 'FAILED', failureCode });
  }

  applyChargeOutcome(o: ChargeOutcome): Promise<ResultOutcome> {
    return this.db.transaction(async (tx) => {
      if (!(await this.claimInbox(tx, o.eventId))) {
        return { kind: 'duplicate' };
      }
      const current = await this.lock(tx, o.paymentId);
      if (!current) return { kind: 'unknown' };
      if (current.amountCents !== o.amountCents) {
        return { kind: 'amount-mismatch' };
      }
      // Si nos rendimos (pasarela caída) pero la pasarela sí cobró, manda la pasarela.
      const gaveUp =
        current.status === 'FAILED' &&
        current.failureCode === GATEWAY_UNAVAILABLE &&
        o.succeeded;
      if (!['PENDING', 'PROCESSING'].includes(current.status) && !gaveUp) {
        return { kind: 'already-final' };
      }
      const [updated] = await tx
        .update(payments)
        .set({
          status: o.succeeded ? 'SUCCEEDED' : 'FAILED',
          providerChargeId: o.chargeId,
          failureCode: o.succeeded ? null : o.failureCode,
          updatedAt: new Date(),
        })
        .where(eq(payments.id, o.paymentId))
        .returning();
      return { kind: 'applied', payment: toRecord(updated) };
    });
  }

  claimRefund(id: string): Promise<PaymentRecord | null> {
    return this.move(id, ['SUCCEEDED'], { status: 'REFUND_PENDING' });
  }

  async releaseRefundClaim(id: string): Promise<void> {
    await this.move(id, ['REFUND_PENDING'], { status: 'SUCCEEDED' });
  }

  async setRefundId(id: string, refundId: string): Promise<void> {
    await this.move(id, ['REFUND_PENDING'], { refundId });
  }

  applyRefundOutcome(o: RefundOutcome): Promise<ResultOutcome> {
    return this.db.transaction(async (tx) => {
      if (!(await this.claimInbox(tx, o.eventId))) {
        return { kind: 'duplicate' };
      }
      const current = await this.lock(tx, o.paymentId);
      if (!current) return { kind: 'unknown' };
      if (current.status !== 'REFUND_PENDING') {
        return { kind: 'already-final' };
      }
      const [updated] = await tx
        .update(payments)
        .set({
          status: o.succeeded ? 'REFUNDED' : 'REFUND_FAILED',
          failureCode: o.succeeded ? current.failureCode : o.reason,
          updatedAt: new Date(),
        })
        .where(eq(payments.id, o.paymentId))
        .returning();
      return { kind: 'applied', payment: toRecord(updated) };
    });
  }

  async findStale(olderThan: Date, limit: number): Promise<PaymentRecord[]> {
    const rows = await this.db
      .select()
      .from(payments)
      .where(
        and(
          inArray(payments.status, ['PROCESSING', 'REFUND_PENDING']),
          lt(payments.updatedAt, olderThan),
        ),
      )
      .orderBy(asc(payments.updatedAt))
      .limit(limit);
    return rows.map(toRecord);
  }

  async purgeInbox(olderThan: Date): Promise<number> {
    const removed = await this.db
      .delete(processedMessages)
      .where(lt(processedMessages.processedAt, olderThan))
      .returning({ id: processedMessages.messageId });
    return removed.length;
  }

  private async claimInbox(tx: Tx, eventId: string): Promise<boolean> {
    const fresh = await tx
      .insert(processedMessages)
      .values({ messageId: eventId, consumer: GATEWAY_CONSUMER })
      .onConflictDoNothing()
      .returning({ messageId: processedMessages.messageId });
    return fresh.length > 0;
  }

  private async lock(tx: Tx, id: string): Promise<PaymentRow | undefined> {
    const [row] = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, id))
      .for('update');
    return row;
  }

  /** Cambio condicional: solo si el pago está en uno de los estados `from`. */
  private async move(
    id: string,
    from: PaymentStatus[],
    changes: Partial<Omit<PaymentRow, 'id'>>,
  ): Promise<PaymentRecord | null> {
    const [row] = await this.db
      .update(payments)
      .set({ ...changes, updatedAt: new Date() })
      .where(and(eq(payments.id, id), inArray(payments.status, from)))
      .returning();
    return row ? toRecord(row) : null;
  }
}
