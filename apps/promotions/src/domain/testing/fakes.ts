import { randomUUID } from 'node:crypto';
import type {
  AppliedDiscount,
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
} from '../ports.js';

interface StoredUse {
  promotionId: string;
  orderId: string;
  customerId: string;
  discount: AppliedDiscount;
  status: RedemptionStatus;
  createdAt: Date;
}

/** Repositorio en memoria con las mismas reglas que el de Postgres. */
export class InMemoryPromotions implements PromotionsRepository {
  readonly promotions = new Map<string, PromotionRecord>();
  readonly uses: StoredUse[] = [];
  readonly books = new Map<string, { categories: string[]; version: number }>();
  now = new Date('2026-06-01T12:00:00.000Z');
  /** Simula que otro pedido se lleva usos justo antes de apartar. */
  stealNextReserve: string[] = [];

  async create(
    definition: PromotionDefinition,
  ): Promise<SaveOutcome<Promotion>> {
    if (definition.code && this.codeTaken(definition.code, null)) {
      return { kind: 'code-taken' };
    }
    const at = this.now.toISOString();
    const record: PromotionRecord = {
      ...definition,
      id: randomUUID(),
      active: true,
      version: 1,
      createdAt: at,
      updatedAt: at,
    };
    this.promotions.set(record.id, record);
    return { kind: 'ok', value: this.withUses(record) };
  }

  async update(
    id: string,
    version: number,
    definition: PromotionDefinition,
  ): Promise<SaveOutcome<Promotion>> {
    const current = this.promotions.get(id);
    if (!current) return { kind: 'not-found' };
    if (current.version !== version) return { kind: 'version-conflict' };
    if (definition.code && this.codeTaken(definition.code, id)) {
      return { kind: 'code-taken' };
    }
    const updated = { ...current, ...definition, version: version + 1 };
    this.promotions.set(id, updated);
    return { kind: 'ok', value: this.withUses(updated) };
  }

  async setActive(id: string, active: boolean): Promise<Promotion | null> {
    const current = this.promotions.get(id);
    if (!current) return null;
    const updated = { ...current, active, version: current.version + 1 };
    this.promotions.set(id, updated);
    return this.withUses(updated);
  }

  async get(id: string): Promise<Promotion | null> {
    const p = this.promotions.get(id);
    return p ? this.withUses(p) : null;
  }

  async list({ page, pageSize }: Pagination) {
    const all = [...this.promotions.values()];
    return {
      items: all
        .slice((page - 1) * pageSize, page * pageSize)
        .map((p) => this.withUses(p)),
      total: all.length,
    };
  }

  async findAutomatic(now: Date): Promise<PromotionRecord[]> {
    return [...this.promotions.values()].filter(
      (p) =>
        p.code === null &&
        p.active &&
        Date.parse(p.startsAt) <= now.getTime() &&
        now.getTime() < Date.parse(p.endsAt),
    );
  }

  async findByCode(code: string): Promise<PromotionRecord | null> {
    return [...this.promotions.values()].find((p) => p.code === code) ?? null;
  }

  async usage(
    ids: readonly string[],
    customerId: string,
  ): Promise<Map<string, Usage>> {
    return new Map(ids.map((id) => [id, this.count(id, customerId)]));
  }

  async bookCategories(
    bookIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    return new Map(
      bookIds.flatMap((id) => {
        const book = this.books.get(id);
        return book ? [[id, book.categories] as const] : [];
      }),
    );
  }

  async applyBookSnapshot(s: BookSnapshotEvent): Promise<'applied' | 'stale'> {
    const current = this.books.get(s.bookId);
    if (current && current.version >= s.version) return 'stale';
    this.books.set(s.bookId, { categories: s.categories, version: s.version });
    return 'applied';
  }

  async reserveUses(
    orderId: string,
    customerId: string,
    uses: readonly UseToReserve[],
  ): Promise<ReserveUsesOutcome> {
    const existing = this.uses.filter((u) => u.orderId === orderId);
    if (existing.length > 0) {
      return { kind: 'duplicate', discounts: existing.map((u) => u.discount) };
    }
    for (const promotionId of this.stealNextReserve) {
      this.uses.push({
        promotionId,
        orderId: randomUUID(),
        customerId: randomUUID(),
        discount: { promotionId, name: 'otro', code: null, amountCents: 1 },
        status: 'RESERVED',
        createdAt: this.now,
      });
    }
    this.stealNextReserve = [];
    const full = uses
      .filter((u) => {
        const used = this.count(u.discount.promotionId, customerId);
        return (
          (u.maxUses !== null && used.total >= u.maxUses) ||
          (u.maxUsesPerCustomer !== null &&
            used.byCustomer >= u.maxUsesPerCustomer)
        );
      })
      .map((u) => u.discount.promotionId);
    if (full.length > 0) return { kind: 'limit-reached', promotionIds: full };
    for (const u of uses) {
      this.uses.push({
        promotionId: u.discount.promotionId,
        orderId,
        customerId,
        discount: u.discount,
        status: 'RESERVED',
        createdAt: this.now,
      });
    }
    return { kind: 'reserved' };
  }

  async moveUses(
    orderId: string,
    from: readonly RedemptionStatus[],
    to: RedemptionStatus,
  ): Promise<number> {
    let moved = 0;
    for (const u of this.uses) {
      if (u.orderId === orderId && from.includes(u.status)) {
        u.status = to;
        moved += 1;
      }
    }
    return moved;
  }

  async releaseStale(olderThan: Date): Promise<number> {
    let moved = 0;
    for (const u of this.uses) {
      if (u.status === 'RESERVED' && u.createdAt < olderThan) {
        u.status = 'RELEASED';
        moved += 1;
      }
    }
    return moved;
  }

  statusOf(orderId: string): RedemptionStatus[] {
    return this.uses.filter((u) => u.orderId === orderId).map((u) => u.status);
  }

  private count(promotionId: string, customerId: string): Usage {
    const live = this.uses.filter(
      (u) => u.promotionId === promotionId && u.status !== 'RELEASED',
    );
    return {
      total: live.length,
      byCustomer: live.filter((u) => u.customerId === customerId).length,
    };
  }

  private codeTaken(code: string, exceptId: string | null): boolean {
    return [...this.promotions.values()].some(
      (p) => p.code === code && p.id !== exceptId,
    );
  }

  private withUses(p: PromotionRecord): Promotion {
    const mine = this.uses.filter((u) => u.promotionId === p.id);
    return {
      ...p,
      uses: {
        reserved: mine.filter((u) => u.status === 'RESERVED').length,
        consumed: mine.filter((u) => u.status === 'CONSUMED').length,
      },
    };
  }
}
