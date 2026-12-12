import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DATABASE } from '@bookstore/common';
import type {
  GatewayResult,
  GatewayResultOutcome,
  NewPayment,
  PaymentRecord,
  PaymentsRepository,
} from '../../domain/ports.js';
import * as schema from './schema.js';

const { payments, processedMessages } = schema;

const WEBHOOKS_CONSUMER = 'payments.gateway-webhooks';

type PaymentRow = typeof payments.$inferSelect;

const toRecord = (row: PaymentRow): PaymentRecord => ({
  id: row.id,
  orderId: row.orderId,
  customerId: row.customerId,
  amountCents: row.amountCents,
  currency: row.currency,
  status: row.status,
  providerChargeId: row.providerChargeId,
  failureCode: row.failureCode,
  correlationId: row.correlationId,
});

@Injectable()
export class DrizzlePaymentsRepository implements PaymentsRepository {
  constructor(
    @Inject(DATABASE) private readonly db: NodePgDatabase<typeof schema>,
  ) {}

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
    const [existing] = await this.db
      .select()
      .from(payments)
      .where(eq(payments.orderId, payment.orderId));
    return toRecord(existing);
  }

  async markProcessing(id: string, chargeId: string): Promise<void> {
    await this.db
      .update(payments)
      .set({
        status: 'PROCESSING',
        providerChargeId: chargeId,
        updatedAt: new Date(),
      })
      .where(and(eq(payments.id, id), eq(payments.status, 'PENDING')));
  }

  async markFailed(
    id: string,
    failureCode: string,
  ): Promise<PaymentRecord | null> {
    const [row] = await this.db
      .update(payments)
      .set({ status: 'FAILED', failureCode, updatedAt: new Date() })
      .where(and(eq(payments.id, id), eq(payments.status, 'PENDING')))
      .returning();
    return row ? toRecord(row) : null;
  }

  applyGatewayResult(result: GatewayResult): Promise<GatewayResultOutcome> {
    return this.db.transaction(async (tx) => {
      const fresh = await tx
        .insert(processedMessages)
        .values({ messageId: result.eventId, consumer: WEBHOOKS_CONSUMER })
        .onConflictDoNothing()
        .returning({ messageId: processedMessages.messageId });
      if (fresh.length === 0) {
        return { kind: 'duplicate' };
      }

      const [current] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, result.paymentId))
        .for('update');
      if (!current) {
        return { kind: 'unknown' };
      }
      if (current.amountCents !== result.amountCents) {
        return { kind: 'amount-mismatch' };
      }

      const [updated] = await tx
        .update(payments)
        .set({
          status: result.succeeded ? 'SUCCEEDED' : 'FAILED',
          providerChargeId: result.chargeId,
          failureCode: result.failureCode,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(payments.id, result.paymentId),
            inArray(payments.status, ['PENDING', 'PROCESSING']),
          ),
        )
        .returning();
      return updated
        ? { kind: 'applied', payment: toRecord(updated) }
        : { kind: 'already-final' };
    });
  }
}
