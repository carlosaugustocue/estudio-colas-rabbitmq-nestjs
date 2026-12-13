import { z } from 'zod';
import { actorSchema, paginationSchema } from '../common/common.schemas.js';

/** Routing keys de bookstore.rpc atendidas por el servicio inventory. */
export const INVENTORY_RPC = {
  RECORD_MOVEMENT: 'inventory.record-movement',
  GET_STOCK: 'inventory.get-stock',
  LIST_MOVEMENTS: 'inventory.list-movements',
  GET_AVAILABILITY: 'inventory.get-availability',
  LIST_WAREHOUSES: 'inventory.list-warehouses',
} as const;

/**
 * Tipos de movimiento del kardex. Los tres primeros los registra bodega a
 * mano; SALE lo crea la saga al confirmar un pedido. Las reservas no van al
 * kardex: no cambian las unidades en bodega, solo cuántas están apartadas.
 */
export const MOVEMENT_TYPES = [
  'RECEIPT',
  'WRITE_OFF',
  'ADJUSTMENT',
  'SALE',
  /** Unidades vendidas que vuelven a bodega (pedido cancelado). */
  'RETURN',
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

const MAX_UNITS = 10_000;

export const warehouseCodeSchema = z
  .string()
  .regex(/^[A-Z]{3}-\d{2}$/, 'código de bodega inválido (ej. BOG-01)');

const reason = z.string().trim().min(3).max(300);

/**
 * - RECEIPT: entra mercancía (cantidad positiva; motivo opcional).
 * - WRITE_OFF: sale por daño o pérdida (cantidad positiva que se resta; motivo obligatorio).
 * - ADJUSTMENT: corrección tras un conteo físico (con signo; motivo obligatorio).
 */
export const movementSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('RECEIPT'),
    quantity: z.number().int().min(1).max(MAX_UNITS),
    reason: reason.optional(),
  }),
  z.object({
    type: z.literal('WRITE_OFF'),
    quantity: z.number().int().min(1).max(MAX_UNITS),
    reason,
  }),
  z.object({
    type: z.literal('ADJUSTMENT'),
    quantity: z
      .number()
      .int()
      .min(-MAX_UNITS)
      .max(MAX_UNITS)
      .refine((q) => q !== 0, 'el ajuste no puede ser 0'),
    reason,
  }),
]);

export const recordMovementRequestSchema = z.object({
  actor: actorSchema,
  bookId: z.uuid(),
  warehouseCode: warehouseCodeSchema,
  movement: movementSchema,
});

/** Consultas internas de bodega: llevan actor porque solo las ve el personal. */
export const getStockRequestSchema = z.object({
  actor: actorSchema,
  bookId: z.uuid(),
});

export const listMovementsRequestSchema = paginationSchema.extend({
  actor: actorSchema,
  bookId: z.uuid(),
});

export const getAvailabilityRequestSchema = z.object({
  bookIds: z.array(z.uuid()).min(1).max(100),
});

export const listWarehousesRequestSchema = z.object({ actor: actorSchema });

export type Movement = z.infer<typeof movementSchema>;
export type RecordMovementRequest = z.infer<typeof recordMovementRequestSchema>;
export type GetStockRequest = z.infer<typeof getStockRequestSchema>;
export type ListMovementsRequest = z.infer<typeof listMovementsRequestSchema>;
export type GetAvailabilityRequest = z.infer<
  typeof getAvailabilityRequestSchema
>;
export type ListWarehousesRequest = z.infer<typeof listWarehousesRequestSchema>;

export interface Warehouse {
  code: string;
  name: string;
}

export interface StockLevel {
  warehouseCode: string;
  warehouseName: string;
  onHand: number;
  /** Apartado por pedidos en curso (se usa desde la fase 3). */
  reserved: number;
  available: number;
}

export interface BookStock {
  bookId: string;
  isbn: string;
  title: string;
  sellable: boolean;
  lowStockThreshold: number;
  totalAvailable: number;
  warehouses: StockLevel[];
}

export interface StockMovement {
  id: string;
  warehouseCode: string;
  type: MovementType;
  /** Con signo: positivo entra, negativo sale. */
  quantity: number;
  balanceAfter: number;
  reason: string | null;
  actorId: string | null;
  correlationId: string | null;
  createdAt: string;
}

export interface RecordedMovement {
  movement: StockMovement;
  stock: BookStock;
}

/** Vista pública: cuántas unidades se pueden vender, sin detalle por bodega. */
export interface Availability {
  bookId: string;
  available: number;
  inStock: boolean;
}
