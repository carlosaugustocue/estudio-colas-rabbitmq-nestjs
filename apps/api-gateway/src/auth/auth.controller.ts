import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  AUTH_RPC,
  loginRequestSchema,
  refreshRequestSchema,
  registerRequestSchema,
  type AccessTokenClaims,
  type AuthSession,
  type LoginRequest,
  type PublicUser,
  type RefreshRequest,
  type RegisterRequest,
  type TokenPair,
} from '@bookstore/contracts';
import { RpcClient } from '../rpc/rpc-client.js';
import { CorrelationId, CurrentUser, Public } from './decorators.js';

/** Límite estricto contra fuerza bruta: 5 intentos por minuto por IP. */
const STRICT_LIMIT = { default: { limit: 5, ttl: 60_000 } };

@Controller('auth')
export class AuthController {
  constructor(private readonly rpc: RpcClient) {}

  @Public()
  @Throttle(STRICT_LIMIT)
  @Post('register')
  register(
    @Body({ schema: registerRequestSchema }) body: RegisterRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<AuthSession> {
    return this.rpc.call(AUTH_RPC.REGISTER, body, correlationId);
  }

  @Public()
  @Throttle(STRICT_LIMIT)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(
    @Body({ schema: loginRequestSchema }) body: LoginRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<AuthSession> {
    return this.rpc.call(AUTH_RPC.LOGIN, body, correlationId);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(
    @Body({ schema: refreshRequestSchema }) body: RefreshRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<TokenPair> {
    return this.rpc.call(AUTH_RPC.REFRESH, body, correlationId);
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Body({ schema: refreshRequestSchema }) body: RefreshRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<void> {
    await this.rpc.call(AUTH_RPC.LOGOUT, body, correlationId);
  }

  @Get('me')
  me(
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<PublicUser> {
    return this.rpc.call(
      AUTH_RPC.GET_USER,
      { userId: user.sub },
      correlationId,
    );
  }
}
