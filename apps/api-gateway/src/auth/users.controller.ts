import { Body, Controller, Param, Patch } from '@nestjs/common';
import { z } from 'zod';
import {
  AUTH_RPC,
  ROLES,
  type AccessTokenClaims,
  type PublicUser,
  type Role,
} from '@bookstore/contracts';
import { RpcClient } from '../rpc/rpc-client.js';
import { CorrelationId, CurrentUser, Roles } from './decorators.js';

const changeRoleBodySchema = z.object({ role: z.enum(ROLES) });

@Controller('users')
export class UsersController {
  constructor(private readonly rpc: RpcClient) {}

  /** Solo ADMIN. auth lo vuelve a comprobar en su propia base de datos. */
  @Roles('ADMIN')
  @Patch(':id/role')
  changeRole(
    @Param('id', { schema: z.uuid() }) userId: string,
    @Body({ schema: changeRoleBodySchema }) body: { role: Role },
    @CurrentUser() actor: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<PublicUser> {
    return this.rpc.call(
      AUTH_RPC.CHANGE_ROLE,
      { actorId: actor.sub, userId, role: body.role },
      correlationId,
    );
  }
}
