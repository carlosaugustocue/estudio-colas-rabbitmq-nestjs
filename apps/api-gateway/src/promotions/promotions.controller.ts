import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import {
  PROMOTIONS_RPC,
  paginationSchema,
  promotionDefinitionSchema,
  type AccessTokenClaims,
  type Page,
  type Pagination,
  type Promotion,
  type PromotionDefinition,
} from '@bookstore/contracts';
import { CorrelationId, CurrentUser, Roles } from '../auth/decorators.js';
import { actorOf } from '../catalog/books.controller.js';
import { RpcClient } from '../rpc/rpc-client.js';

const uuidParam = { schema: z.uuid() };

const updateBodySchema = z.object({
  version: z.number().int().positive(),
  definition: promotionDefinitionSchema,
});

const activeBodySchema = z.object({ active: z.boolean() });

/** Gestión de promociones y cupones: solo ADMIN (promotions lo comprueba también). */
@Controller('promotions')
@Roles('ADMIN')
export class PromotionsController {
  constructor(private readonly rpc: RpcClient) {}

  @Post()
  create(
    @CurrentUser() user: AccessTokenClaims,
    @Body({ schema: promotionDefinitionSchema })
    definition: PromotionDefinition,
    @CorrelationId() correlationId?: string,
  ): Promise<Promotion> {
    return this.rpc.call(
      PROMOTIONS_RPC.CREATE,
      { actor: actorOf(user), definition },
      correlationId,
    );
  }

  @Get()
  list(
    @CurrentUser() user: AccessTokenClaims,
    @Query({ schema: paginationSchema }) query: Pagination,
    @CorrelationId() correlationId?: string,
  ): Promise<Page<Promotion>> {
    return this.rpc.call(
      PROMOTIONS_RPC.LIST,
      { actor: actorOf(user), ...query },
      correlationId,
    );
  }

  @Get(':id')
  get(
    @CurrentUser() user: AccessTokenClaims,
    @Param('id', uuidParam) id: string,
    @CorrelationId() correlationId?: string,
  ): Promise<Promotion> {
    return this.rpc.call(
      PROMOTIONS_RPC.GET,
      { actor: actorOf(user), id },
      correlationId,
    );
  }

  /** Reemplaza la definición completa; `version` evita pisar el cambio de otro admin. */
  @Put(':id')
  update(
    @CurrentUser() user: AccessTokenClaims,
    @Param('id', uuidParam) id: string,
    @Body({ schema: updateBodySchema }) body: z.infer<typeof updateBodySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<Promotion> {
    return this.rpc.call(
      PROMOTIONS_RPC.UPDATE,
      { actor: actorOf(user), id, ...body },
      correlationId,
    );
  }

  /** Activa o desactiva sin borrar (los usos y el historial se conservan). */
  @Post(':id/active')
  @HttpCode(HttpStatus.OK)
  setActive(
    @CurrentUser() user: AccessTokenClaims,
    @Param('id', uuidParam) id: string,
    @Body({ schema: activeBodySchema }) body: z.infer<typeof activeBodySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<Promotion> {
    return this.rpc.call(
      PROMOTIONS_RPC.SET_ACTIVE,
      { actor: actorOf(user), id, active: body.active },
      correlationId,
    );
  }
}
