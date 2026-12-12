import { Injectable, Logger } from '@nestjs/common';
import { RabbitRPC } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import type { z } from 'zod';
import {
  AUTH_RPC,
  EXCHANGES,
  MESSAGE_HEADERS,
  changeRoleRequestSchema,
  getUserRequestSchema,
  loginRequestSchema,
  refreshRequestSchema,
  registerRequestSchema,
  rpcFail,
  type AuthSession,
  type PublicUser,
  type RpcResult,
  type TokenPair,
} from '@bookstore/contracts';
import { AuthService } from '../../domain/auth.service.js';

const rpcQueue = (routingKey: string) => ({
  exchange: EXCHANGES.RPC,
  routingKey,
  queue: `auth.rpc.${routingKey.replace('auth.', '')}`,
  queueOptions: { durable: true },
});

const correlationOf = (msg: ConsumeMessage): string | undefined => {
  const value: unknown =
    msg.properties.headers?.[MESSAGE_HEADERS.CORRELATION_ID];
  return typeof value === 'string' ? value : undefined;
};

/**
 * Puerta de entrada RPC del servicio. Vuelve a validar cada petición aunque
 * el gateway ya lo hizo: ningún servicio confía en lo que recibe por la red.
 */
@Injectable()
export class AuthRpcHandlers {
  private readonly logger = new Logger(AuthRpcHandlers.name);

  constructor(private readonly auth: AuthService) {}

  @RabbitRPC(rpcQueue(AUTH_RPC.REGISTER))
  register(
    payload: unknown,
    msg: ConsumeMessage,
  ): Promise<RpcResult<AuthSession>> {
    return this.run(AUTH_RPC.REGISTER, registerRequestSchema, payload, (req) =>
      this.auth.register(req, correlationOf(msg)),
    );
  }

  @RabbitRPC(rpcQueue(AUTH_RPC.LOGIN))
  login(payload: unknown): Promise<RpcResult<AuthSession>> {
    return this.run(AUTH_RPC.LOGIN, loginRequestSchema, payload, (req) =>
      this.auth.login(req),
    );
  }

  @RabbitRPC(rpcQueue(AUTH_RPC.REFRESH))
  refresh(payload: unknown): Promise<RpcResult<TokenPair>> {
    return this.run(AUTH_RPC.REFRESH, refreshRequestSchema, payload, (req) =>
      this.auth.refresh(req),
    );
  }

  @RabbitRPC(rpcQueue(AUTH_RPC.LOGOUT))
  logout(payload: unknown): Promise<RpcResult<{ loggedOut: true }>> {
    return this.run(AUTH_RPC.LOGOUT, refreshRequestSchema, payload, (req) =>
      this.auth.logout(req),
    );
  }

  @RabbitRPC(rpcQueue(AUTH_RPC.GET_USER))
  getUser(payload: unknown): Promise<RpcResult<PublicUser>> {
    return this.run(AUTH_RPC.GET_USER, getUserRequestSchema, payload, (req) =>
      this.auth.getUser(req),
    );
  }

  @RabbitRPC(rpcQueue(AUTH_RPC.CHANGE_ROLE))
  changeRole(
    payload: unknown,
    msg: ConsumeMessage,
  ): Promise<RpcResult<PublicUser>> {
    return this.run(
      AUTH_RPC.CHANGE_ROLE,
      changeRoleRequestSchema,
      payload,
      (req) => this.auth.changeRole(req, correlationOf(msg)),
    );
  }

  private async run<S extends z.ZodType, R>(
    operation: string,
    schema: S,
    payload: unknown,
    action: (req: z.infer<S>) => Promise<RpcResult<R>>,
  ): Promise<RpcResult<R>> {
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      return rpcFail('VALIDATION_FAILED', 'Datos inválidos');
    }
    try {
      return await action(parsed.data);
    } catch (error: unknown) {
      this.logger.error({
        msg: 'Error inesperado en RPC',
        operation,
        err: error,
      });
      return rpcFail('INTERNAL', 'Error interno');
    }
  }
}
