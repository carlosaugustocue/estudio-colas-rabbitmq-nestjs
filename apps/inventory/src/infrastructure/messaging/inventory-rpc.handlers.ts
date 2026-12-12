import { Injectable, Logger } from '@nestjs/common';
import { RabbitRPC } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  INVENTORY_RPC,
  getAvailabilityRequestSchema,
  getStockRequestSchema,
  listMovementsRequestSchema,
  listWarehousesRequestSchema,
  recordMovementRequestSchema,
  type Availability,
  type BookStock,
  type Page,
  type RecordedMovement,
  type RpcResult,
  type StockMovement,
  type Warehouse,
} from '@bookstore/contracts';
import {
  correlationIdOf,
  handleRpc,
  rpcSubscription,
} from '@bookstore/messaging';
import { InventoryService } from '../../domain/inventory.service.js';

/** Puerta de entrada RPC de inventory. Vuelve a validar cada petición. */
@Injectable()
export class InventoryRpcHandlers {
  private readonly logger = new Logger(InventoryRpcHandlers.name);

  constructor(private readonly inventory: InventoryService) {}

  @RabbitRPC(rpcSubscription(INVENTORY_RPC.RECORD_MOVEMENT))
  recordMovement(
    payload: unknown,
    msg: ConsumeMessage,
  ): Promise<RpcResult<RecordedMovement>> {
    return handleRpc(
      this.logger,
      INVENTORY_RPC.RECORD_MOVEMENT,
      recordMovementRequestSchema,
      payload,
      (req) => this.inventory.recordMovement(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(INVENTORY_RPC.GET_STOCK))
  getStock(payload: unknown): Promise<RpcResult<BookStock>> {
    return handleRpc(
      this.logger,
      INVENTORY_RPC.GET_STOCK,
      getStockRequestSchema,
      payload,
      (req) => this.inventory.getStock(req),
    );
  }

  @RabbitRPC(rpcSubscription(INVENTORY_RPC.LIST_MOVEMENTS))
  listMovements(payload: unknown): Promise<RpcResult<Page<StockMovement>>> {
    return handleRpc(
      this.logger,
      INVENTORY_RPC.LIST_MOVEMENTS,
      listMovementsRequestSchema,
      payload,
      (req) => this.inventory.listMovements(req),
    );
  }

  @RabbitRPC(rpcSubscription(INVENTORY_RPC.GET_AVAILABILITY))
  availability(payload: unknown): Promise<RpcResult<Availability[]>> {
    return handleRpc(
      this.logger,
      INVENTORY_RPC.GET_AVAILABILITY,
      getAvailabilityRequestSchema,
      payload,
      (req) => this.inventory.availability(req),
    );
  }

  @RabbitRPC(rpcSubscription(INVENTORY_RPC.LIST_WAREHOUSES))
  listWarehouses(payload: unknown): Promise<RpcResult<Warehouse[]>> {
    return handleRpc(
      this.logger,
      INVENTORY_RPC.LIST_WAREHOUSES,
      listWarehousesRequestSchema,
      payload,
      (req) => this.inventory.listWarehouses(req),
    );
  }
}
