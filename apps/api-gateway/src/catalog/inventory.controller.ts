import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  INVENTORY_RPC,
  movementSchema,
  paginationSchema,
  warehouseCodeSchema,
  type AccessTokenClaims,
  type BookStock,
  type Movement,
  type Page,
  type RecordedMovement,
  type StockMovement,
  type Warehouse,
} from '@bookstore/contracts';
import { CorrelationId, CurrentUser, Roles } from '../auth/decorators.js';
import { RpcClient } from '../rpc/rpc-client.js';
import { actorOf } from './books.controller.js';

const movementBodySchema = z.object({
  warehouseCode: warehouseCodeSchema,
  movement: movementSchema,
});

const bookIdParam = { schema: z.uuid() };

/** Gestión de bodega: solo personal de bodega y administradores. */
@Controller('inventory')
@Roles('WAREHOUSE', 'ADMIN')
export class InventoryController {
  constructor(private readonly rpc: RpcClient) {}

  @Get('warehouses')
  warehouses(
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<Warehouse[]> {
    return this.rpc.call(
      INVENTORY_RPC.LIST_WAREHOUSES,
      { actor: actorOf(user) },
      correlationId,
    );
  }

  @Get('books/:bookId')
  stock(
    @Param('bookId', bookIdParam) bookId: string,
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<BookStock> {
    return this.rpc.call(
      INVENTORY_RPC.GET_STOCK,
      { actor: actorOf(user), bookId },
      correlationId,
    );
  }

  @Post('books/:bookId/movements')
  recordMovement(
    @Param('bookId', bookIdParam) bookId: string,
    @Body({ schema: movementBodySchema })
    body: { warehouseCode: string; movement: Movement },
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<RecordedMovement> {
    return this.rpc.call(
      INVENTORY_RPC.RECORD_MOVEMENT,
      { actor: actorOf(user), bookId, ...body },
      correlationId,
    );
  }

  @Get('books/:bookId/movements')
  movements(
    @Param('bookId', bookIdParam) bookId: string,
    @Query({ schema: paginationSchema })
    pagination: z.infer<typeof paginationSchema>,
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<Page<StockMovement>> {
    return this.rpc.call(
      INVENTORY_RPC.LIST_MOVEMENTS,
      { actor: actorOf(user), bookId, ...pagination },
      correlationId,
    );
  }
}
