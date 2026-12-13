import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { TransactionContext } from '@bookstore/common';
import type {
  BookSnapshotEvent,
  Pagination,
  Promotion,
  PromotionDefinition,
} from '@bookstore/contracts';
import type {
  PromotionRecord,
  PromotionsRepository,
  RedemptionStatus,
  ReserveUsesOutcome,
  SaveOutcome,
  Usage,
  UseToReserve,
} from '../../domain/ports.js';
import * as schema from './schema.js';
import { books, promotions, redemptions } from './schema.js';

type Db = NodePgDatabase<typeof schema>;
type Executor = Pick<Db, 'select'>;
type Row = typeof promotions.$inferSelect;

const UNIQUE_VIOLATION = '23505';

const isUniqueViolation = (error: unknown): boolean => {
  const cause = (error as { cause?: { code?: string } }).cause;
  return (
    (error as { code?: string }).code === UNIQUE_VIOLATION ||
    cause?.code === UNIQUE_VIOLATION
  );
};

const toRecord = (r: Row): PromotionRecord => ({
  id: r.id,
  name: r.name,
  code: r.code,
  rule: r.rule,
  scope: r.scope,
  minSubtotalCents: r.minSubtotalCents,
  stackable: r.stackable,
  startsAt: r.startsAt.toISOString(),
  endsAt: r.endsAt.toISOString(),
  maxUses: r.maxUses,
  maxUsesPerCustomer: r.maxUsesPerCustomer,
  active: r.active,
  version: r.version,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

const columnsOf = (d: PromotionDefinition) => ({
  name: d.name,
  code: d.code,
  rule: d.rule,
  scope: d.scope,
  minSubtotalCents: d.minSubtotalCents,
  stackable: d.stackable,
  startsAt: new Date(d.startsAt),
  endsAt: new Date(d.endsAt),
  maxUses: d.maxUses,
  maxUsesPerCustomer: d.maxUsesPerCustomer,
});

@Injectable()
export class DrizzlePromotionsRepository implements PromotionsRepository {
  constructor(private readonly transactions: TransactionContext) {}

  /** La transacción de la unidad de trabajo en curso, o la base si no hay. */
  private get db(): Db {
    return this.transactions.db as unknown as Db;
  }

  async create(
    definition: PromotionDefinition,
  ): Promise<SaveOutcome<Promotion>> {
    try {
      const [row] = await this.db
        .insert(promotions)
        .values({ id: randomUUID(), ...columnsOf(definition) })
        .returning();
      return { kind: 'ok', value: await this.withUses(row) };
    } catch (error: unknown) {
      if (isUniqueViolation(error)) return { kind: 'code-taken' };
      throw error;
    }
  }

  async update(
    id: string,
    version: number,
    definition: PromotionDefinition,
  ): Promise<SaveOutcome<Promotion>> {
    try {
      const [row] = await this.db
        .update(promotions)
        .set({
          ...columnsOf(definition),
          version: sql`${promotions.version} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(promotions.id, id), eq(promotions.version, version)))
        .returning();
      if (row) return { kind: 'ok', value: await this.withUses(row) };
    } catch (error: unknown) {
      if (isUniqueViolation(error)) return { kind: 'code-taken' };
      throw error;
    }
    const exists = await this.get(id);
    return exists ? { kind: 'version-conflict' } : { kind: 'not-found' };
  }

  async setActive(id: string, active: boolean): Promise<Promotion | null> {
    const [row] = await this.db
      .update(promotions)
      .set({
        active,
        version: sql`${promotions.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(promotions.id, id))
      .returning();
    return row ? this.withUses(row) : null;
  }

  async get(id: string): Promise<Promotion | null> {
    const [row] = await this.db
      .select()
      .from(promotions)
      .where(eq(promotions.id, id));
    return row ? this.withUses(row) : null;
  }

  async list({ page, pageSize }: Pagination) {
    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(promotions)
        .orderBy(desc(promotions.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ total: count() }).from(promotions),
    ]);
    const uses = await this.useCounts(rows.map((r) => r.id));
    return {
      items: rows.map((r) => ({
        ...toRecord(r),
        uses: uses.get(r.id) ?? { reserved: 0, consumed: 0 },
      })),
      total,
    };
  }

  async findAutomatic(now: Date): Promise<PromotionRecord[]> {
    const rows = await this.db
      .select()
      .from(promotions)
      .where(
        and(
          sql`${promotions.code} is null`,
          eq(promotions.active, true),
          sql`${promotions.startsAt} <= ${now}`,
          sql`${promotions.endsAt} > ${now}`,
        ),
      )
      .orderBy(asc(promotions.id));
    return rows.map(toRecord);
  }

  async findByCode(code: string): Promise<PromotionRecord | null> {
    const [row] = await this.db
      .select()
      .from(promotions)
      .where(eq(promotions.code, code));
    return row ? toRecord(row) : null;
  }

  usage(
    promotionIds: readonly string[],
    customerId: string,
  ): Promise<Map<string, Usage>> {
    return this.countUsage(this.db, promotionIds, customerId);
  }

  async bookCategories(
    bookIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    if (bookIds.length === 0) return new Map();
    const rows = await this.db
      .select({ bookId: books.bookId, categories: books.categories })
      .from(books)
      .where(inArray(books.bookId, [...bookIds]));
    return new Map(rows.map((r) => [r.bookId, r.categories]));
  }

  async applyBookSnapshot(s: BookSnapshotEvent): Promise<'applied' | 'stale'> {
    const values = {
      categories: s.categories,
      version: s.version,
      updatedAt: new Date(),
    };
    const written = await this.db
      .insert(books)
      .values({ bookId: s.bookId, ...values })
      .onConflictDoUpdate({
        target: books.bookId,
        set: values,
        setWhere: sql`${books.version} < ${s.version}`,
      })
      .returning({ bookId: books.bookId });
    return written.length > 0 ? 'applied' : 'stale';
  }

  reserveUses(
    orderId: string,
    customerId: string,
    uses: readonly UseToReserve[],
  ): Promise<ReserveUsesOutcome> {
    return this.db.transaction(async (tx) => {
      const existing = await tx
        .select({ discount: redemptions.discount })
        .from(redemptions)
        .where(eq(redemptions.orderId, orderId));
      if (existing.length > 0) {
        return {
          kind: 'duplicate',
          discounts: existing.map((e) => e.discount),
        };
      }

      const ids = uses.map((u) => u.discount.promotionId).sort();
      // Bloquea las promociones (en orden fijo, sin deadlocks): otro pedido que
      // quiera su último uso espera a que esta transacción termine.
      await tx
        .select({ id: promotions.id })
        .from(promotions)
        .where(inArray(promotions.id, ids))
        .orderBy(asc(promotions.id))
        .for('update');
      const usage = await this.countUsage(tx, ids, customerId);
      const full = uses
        .filter((u) => {
          const used = usage.get(u.discount.promotionId) ?? {
            total: 0,
            byCustomer: 0,
          };
          return (
            (u.maxUses !== null && used.total >= u.maxUses) ||
            (u.maxUsesPerCustomer !== null &&
              used.byCustomer >= u.maxUsesPerCustomer)
          );
        })
        .map((u) => u.discount.promotionId);
      if (full.length > 0) {
        return { kind: 'limit-reached', promotionIds: full };
      }

      await tx.insert(redemptions).values(
        uses.map((u) => ({
          promotionId: u.discount.promotionId,
          orderId,
          customerId,
          discount: u.discount,
        })),
      );
      return { kind: 'reserved' };
    });
  }

  async moveUses(
    orderId: string,
    from: readonly RedemptionStatus[],
    to: RedemptionStatus,
  ): Promise<number> {
    const moved = await this.db
      .update(redemptions)
      .set({ status: to, updatedAt: new Date() })
      .where(
        and(
          eq(redemptions.orderId, orderId),
          inArray(redemptions.status, [...from]),
        ),
      )
      .returning({ id: redemptions.id });
    return moved.length;
  }

  async releaseStale(olderThan: Date): Promise<number> {
    const moved = await this.db
      .update(redemptions)
      .set({ status: 'RELEASED', updatedAt: new Date() })
      .where(
        and(
          eq(redemptions.status, 'RESERVED'),
          lt(redemptions.createdAt, olderThan),
        ),
      )
      .returning({ id: redemptions.id });
    return moved.length;
  }

  private async countUsage(
    db: Executor,
    promotionIds: readonly string[],
    customerId: string,
  ): Promise<Map<string, Usage>> {
    if (promotionIds.length === 0) return new Map();
    const rows = await db
      .select({
        promotionId: redemptions.promotionId,
        total: count(),
        byCustomer: sql<number>`count(*) filter (where ${redemptions.customerId} = ${customerId})::int`,
      })
      .from(redemptions)
      .where(
        and(
          inArray(redemptions.promotionId, [...promotionIds]),
          ne(redemptions.status, 'RELEASED'),
        ),
      )
      .groupBy(redemptions.promotionId);
    return new Map(
      rows.map((r) => [
        r.promotionId,
        { total: r.total, byCustomer: r.byCustomer },
      ]),
    );
  }

  private async useCounts(
    promotionIds: readonly string[],
  ): Promise<Map<string, Promotion['uses']>> {
    if (promotionIds.length === 0) return new Map();
    const rows = await this.db
      .select({
        promotionId: redemptions.promotionId,
        reserved: sql<number>`count(*) filter (where ${redemptions.status} = 'RESERVED')::int`,
        consumed: sql<number>`count(*) filter (where ${redemptions.status} = 'CONSUMED')::int`,
      })
      .from(redemptions)
      .where(inArray(redemptions.promotionId, [...promotionIds]))
      .groupBy(redemptions.promotionId);
    return new Map(
      rows.map((r) => [
        r.promotionId,
        { reserved: r.reserved, consumed: r.consumed },
      ]),
    );
  }

  private async withUses(row: Row): Promise<Promotion> {
    const uses = await this.useCounts([row.id]);
    return {
      ...toRecord(row),
      uses: uses.get(row.id) ?? { reserved: 0, consumed: 0 },
    };
  }
}
