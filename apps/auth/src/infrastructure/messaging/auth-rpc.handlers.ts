import { Injectable, Logger } from '@nestjs/common';
import { RabbitRPC } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  AUTH_RPC,
  changePasswordRequestSchema,
  changeRoleRequestSchema,
  requestPasswordResetSchema,
  resendVerificationRequestSchema,
  resetPasswordRequestSchema,
  verifyEmailRequestSchema,
  getUserRequestSchema,
  loginRequestSchema,
  refreshRequestSchema,
  registerRequestSchema,
  type AuthSession,
  type PublicUser,
  type RpcResult,
  type TokenPair,
} from '@bookstore/contracts';
import {
  correlationIdOf,
  handleRpc,
  rpcSubscription,
} from '@bookstore/messaging';
import { AccountService } from '../../domain/account.service.js';
import { AuthService } from '../../domain/auth.service.js';

/**
 * Puerta de entrada RPC del servicio. Vuelve a validar cada petición aunque
 * el gateway ya lo hizo: ningún servicio confía en lo que recibe por la red.
 */
@Injectable()
export class AuthRpcHandlers {
  private readonly logger = new Logger(AuthRpcHandlers.name);

  constructor(
    private readonly auth: AuthService,
    private readonly account: AccountService,
  ) {}

  @RabbitRPC(rpcSubscription(AUTH_RPC.REGISTER))
  register(
    payload: unknown,
    msg: ConsumeMessage,
  ): Promise<RpcResult<AuthSession>> {
    return handleRpc(
      this.logger,
      AUTH_RPC.REGISTER,
      registerRequestSchema,
      payload,
      (req) => this.auth.register(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(AUTH_RPC.LOGIN))
  login(payload: unknown): Promise<RpcResult<AuthSession>> {
    return handleRpc(
      this.logger,
      AUTH_RPC.LOGIN,
      loginRequestSchema,
      payload,
      (req) => this.auth.login(req),
    );
  }

  @RabbitRPC(rpcSubscription(AUTH_RPC.REFRESH))
  refresh(payload: unknown): Promise<RpcResult<TokenPair>> {
    return handleRpc(
      this.logger,
      AUTH_RPC.REFRESH,
      refreshRequestSchema,
      payload,
      (req) => this.auth.refresh(req),
    );
  }

  @RabbitRPC(rpcSubscription(AUTH_RPC.LOGOUT))
  logout(payload: unknown): Promise<RpcResult<{ loggedOut: true }>> {
    return handleRpc(
      this.logger,
      AUTH_RPC.LOGOUT,
      refreshRequestSchema,
      payload,
      (req) => this.auth.logout(req),
    );
  }

  @RabbitRPC(rpcSubscription(AUTH_RPC.GET_USER))
  getUser(payload: unknown): Promise<RpcResult<PublicUser>> {
    return handleRpc(
      this.logger,
      AUTH_RPC.GET_USER,
      getUserRequestSchema,
      payload,
      (req) => this.auth.getUser(req),
    );
  }

  @RabbitRPC(rpcSubscription(AUTH_RPC.CHANGE_ROLE))
  changeRole(
    payload: unknown,
    msg: ConsumeMessage,
  ): Promise<RpcResult<PublicUser>> {
    return handleRpc(
      this.logger,
      AUTH_RPC.CHANGE_ROLE,
      changeRoleRequestSchema,
      payload,
      (req) => this.auth.changeRole(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(AUTH_RPC.VERIFY_EMAIL))
  verifyEmail(payload: unknown): Promise<RpcResult<PublicUser>> {
    return handleRpc(
      this.logger,
      AUTH_RPC.VERIFY_EMAIL,
      verifyEmailRequestSchema,
      payload,
      (req) => this.account.verifyEmail(req),
    );
  }

  @RabbitRPC(rpcSubscription(AUTH_RPC.RESEND_VERIFICATION))
  resendVerification(
    payload: unknown,
    msg: ConsumeMessage,
  ): Promise<RpcResult<{ sent: true }>> {
    return handleRpc(
      this.logger,
      AUTH_RPC.RESEND_VERIFICATION,
      resendVerificationRequestSchema,
      payload,
      (req) => this.account.resendVerification(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(AUTH_RPC.REQUEST_PASSWORD_RESET))
  requestPasswordReset(
    payload: unknown,
    msg: ConsumeMessage,
  ): Promise<RpcResult<{ accepted: true }>> {
    return handleRpc(
      this.logger,
      AUTH_RPC.REQUEST_PASSWORD_RESET,
      requestPasswordResetSchema,
      payload,
      (req) => this.account.requestPasswordReset(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(AUTH_RPC.RESET_PASSWORD))
  resetPassword(
    payload: unknown,
    msg: ConsumeMessage,
  ): Promise<RpcResult<{ reset: true }>> {
    return handleRpc(
      this.logger,
      AUTH_RPC.RESET_PASSWORD,
      resetPasswordRequestSchema,
      payload,
      (req) => this.account.resetPassword(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(AUTH_RPC.CHANGE_PASSWORD))
  changePassword(
    payload: unknown,
    msg: ConsumeMessage,
  ): Promise<RpcResult<AuthSession>> {
    return handleRpc(
      this.logger,
      AUTH_RPC.CHANGE_PASSWORD,
      changePasswordRequestSchema,
      payload,
      (req) => this.account.changePassword(req, correlationIdOf(msg)),
    );
  }
}
