import { Injectable, Logger } from '@nestjs/common';
import { RabbitRPC } from '@golevelup/nestjs-rabbitmq';
import {
  PROMOTIONS_RPC,
  createPromotionRequestSchema,
  getPromotionRequestSchema,
  listPromotionsRequestSchema,
  quoteRequestSchema,
  reservePromotionsRequestSchema,
  setPromotionActiveRequestSchema,
  updatePromotionRequestSchema,
  type Page,
  type Promotion,
  type Quote,
  type RpcResult,
} from '@bookstore/contracts';
import { handleRpc, rpcSubscription } from '@bookstore/messaging';
import { PricingService } from '../../domain/pricing.service.js';
import { PromotionsAdminService } from '../../domain/promotions-admin.service.js';

/** Puerta de entrada RPC de promotions. Vuelve a validar cada petición. */
@Injectable()
export class PromotionsRpcHandlers {
  private readonly logger = new Logger(PromotionsRpcHandlers.name);

  constructor(
    private readonly admin: PromotionsAdminService,
    private readonly pricing: PricingService,
  ) {}

  @RabbitRPC(rpcSubscription(PROMOTIONS_RPC.CREATE))
  create(payload: unknown): Promise<RpcResult<Promotion>> {
    return handleRpc(
      this.logger,
      PROMOTIONS_RPC.CREATE,
      createPromotionRequestSchema,
      payload,
      (req) => this.admin.create(req),
    );
  }

  @RabbitRPC(rpcSubscription(PROMOTIONS_RPC.UPDATE))
  update(payload: unknown): Promise<RpcResult<Promotion>> {
    return handleRpc(
      this.logger,
      PROMOTIONS_RPC.UPDATE,
      updatePromotionRequestSchema,
      payload,
      (req) => this.admin.update(req),
    );
  }

  @RabbitRPC(rpcSubscription(PROMOTIONS_RPC.SET_ACTIVE))
  setActive(payload: unknown): Promise<RpcResult<Promotion>> {
    return handleRpc(
      this.logger,
      PROMOTIONS_RPC.SET_ACTIVE,
      setPromotionActiveRequestSchema,
      payload,
      (req) => this.admin.setActive(req),
    );
  }

  @RabbitRPC(rpcSubscription(PROMOTIONS_RPC.GET))
  get(payload: unknown): Promise<RpcResult<Promotion>> {
    return handleRpc(
      this.logger,
      PROMOTIONS_RPC.GET,
      getPromotionRequestSchema,
      payload,
      (req) => this.admin.get(req),
    );
  }

  @RabbitRPC(rpcSubscription(PROMOTIONS_RPC.LIST))
  list(payload: unknown): Promise<RpcResult<Page<Promotion>>> {
    return handleRpc(
      this.logger,
      PROMOTIONS_RPC.LIST,
      listPromotionsRequestSchema,
      payload,
      (req) => this.admin.list(req),
    );
  }

  @RabbitRPC(rpcSubscription(PROMOTIONS_RPC.QUOTE))
  quote(payload: unknown): Promise<RpcResult<Quote>> {
    return handleRpc(
      this.logger,
      PROMOTIONS_RPC.QUOTE,
      quoteRequestSchema,
      payload,
      (req) => this.pricing.quote(req),
    );
  }

  @RabbitRPC(rpcSubscription(PROMOTIONS_RPC.RESERVE))
  reserve(payload: unknown): Promise<RpcResult<Quote>> {
    return handleRpc(
      this.logger,
      PROMOTIONS_RPC.RESERVE,
      reservePromotionsRequestSchema,
      payload,
      (req) => this.pricing.reserve(req),
    );
  }
}
