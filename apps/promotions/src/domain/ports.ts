import type {
  AppliedDiscount,
  BookSnapshotEvent,
  Page,
  Pagination,
  Promotion,
  PromotionDefinition,
} from '@bookstore/contracts';

export const REDEMPTION_STATUSES = [
  'RESERVED',
  'CONSUMED',
  'RELEASED',
] as const;
export type RedemptionStatus = (typeof REDEMPTION_STATUSES)[number];

/** Una promoción tal como se guarda (sin los contadores de uso). */
export type PromotionRecord = Omit<Promotion, 'uses'>;

export interface Usage {
  /** Usos apartados + consumidos de la promoción. */
  total: number;
  /** De ellos, los de este cliente. */
  byCustomer: number;
}

/** Un uso que se quiere apartar, con los límites que debe respetar. */
export interface UseToReserve {
  discount: AppliedDiscount;
  maxUses: number | null;
  maxUsesPerCustomer: number | null;
}

export type ReserveUsesOutcome =
  | { kind: 'reserved' }
  /** Otro pedido se llevó el último uso mientras tanto: hay que recalcular sin estas. */
  | { kind: 'limit-reached'; promotionIds: string[] }
  /** Este pedido ya tenía usos apartados (la petición se repitió). */
  | { kind: 'duplicate'; discounts: AppliedDiscount[] };

export type SaveOutcome<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'not-found' }
  | { kind: 'code-taken' }
  | { kind: 'version-conflict' };

export interface PromotionsRepository {
  create(definition: PromotionDefinition): Promise<SaveOutcome<Promotion>>;
  update(
    id: string,
    version: number,
    definition: PromotionDefinition,
  ): Promise<SaveOutcome<Promotion>>;
  setActive(id: string, active: boolean): Promise<Promotion | null>;
  get(id: string): Promise<Promotion | null>;
  list(
    pagination: Pagination,
  ): Promise<Omit<Page<Promotion>, 'page' | 'pageSize'>>;

  /** Promociones automáticas (sin código) activas y vigentes en `now`. */
  findAutomatic(now: Date): Promise<PromotionRecord[]>;
  findByCode(code: string): Promise<PromotionRecord | null>;
  usage(
    promotionIds: readonly string[],
    customerId: string,
  ): Promise<Map<string, Usage>>;

  /** Categorías de cada libro según la copia local del catálogo. */
  bookCategories(bookIds: readonly string[]): Promise<Map<string, string[]>>;
  applyBookSnapshot(snapshot: BookSnapshotEvent): Promise<'applied' | 'stale'>;

  /**
   * En una transacción: bloquea las promociones, vuelve a contar sus usos y,
   * si ninguna se pasa de su límite, aparta un uso de cada una para el pedido.
   */
  reserveUses(
    orderId: string,
    customerId: string,
    uses: readonly UseToReserve[],
  ): Promise<ReserveUsesOutcome>;
  /** Cambia el estado de los usos del pedido que estén en `from`. Devuelve cuántos cambió. */
  moveUses(
    orderId: string,
    from: readonly RedemptionStatus[],
    to: RedemptionStatus,
  ): Promise<number>;
  /** Libera los usos apartados hace más de `olderThan` (pedidos que nunca se crearon). */
  releaseStale(olderThan: Date): Promise<number>;
}

export const PROMOTIONS_PORTS = {
  REPOSITORY: Symbol('PromotionsRepository'),
  /** () => Date: permite fijar la hora en los tests. */
  CLOCK: Symbol('Clock'),
} as const;
