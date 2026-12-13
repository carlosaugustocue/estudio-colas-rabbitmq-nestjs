import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import {
  NOTIFICATIONS_RPC,
  paginationSchema,
  type AccessTokenClaims,
  type Notification,
  type NotificationPage,
} from '@bookstore/contracts';
import { CorrelationId, CurrentUser } from '../auth/decorators.js';
import { actorOf } from '../catalog/books.controller.js';
import { RpcClient } from '../rpc/rpc-client.js';

const listQuerySchema = paginationSchema.extend({
  unreadOnly: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

/** La bandeja de avisos de quien llama (lo suyo y lo de su rol). */
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly rpc: RpcClient) {}

  @Get()
  list(
    @CurrentUser() user: AccessTokenClaims,
    @Query({ schema: listQuerySchema }) query: z.infer<typeof listQuerySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<NotificationPage> {
    return this.rpc.call(
      NOTIFICATIONS_RPC.LIST,
      { actor: actorOf(user), ...query },
      correlationId,
    );
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  markAllRead(
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<{ marked: number }> {
    return this.rpc.call(
      NOTIFICATIONS_RPC.MARK_ALL_READ,
      { actor: actorOf(user) },
      correlationId,
    );
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.OK)
  markRead(
    @CurrentUser() user: AccessTokenClaims,
    @Param('id', { schema: z.uuid() }) id: string,
    @CorrelationId() correlationId?: string,
  ): Promise<Notification> {
    return this.rpc.call(
      NOTIFICATIONS_RPC.MARK_READ,
      { actor: actorOf(user), id },
      correlationId,
    );
  }
}
