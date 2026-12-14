import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import {
  EXCHANGES,
  MESSAGE_HEADERS,
  type RpcErrorCode,
  type RpcResult,
} from '@bookstore/contracts';

import { ActorTokenContext } from './actor-token.context.js';

const RPC_TIMEOUT_MS = 5_000;

const STATUS_BY_CODE: Record<RpcErrorCode, HttpStatus> = {
  VALIDATION_FAILED: HttpStatus.BAD_REQUEST,
  INVALID_CREDENTIALS: HttpStatus.UNAUTHORIZED,
  INVALID_REFRESH_TOKEN: HttpStatus.UNAUTHORIZED,
  INVALID_LINK: HttpStatus.BAD_REQUEST,
  EMAIL_NOT_VERIFIED: HttpStatus.FORBIDDEN,
  TOO_MANY_REQUESTS: HttpStatus.TOO_MANY_REQUESTS,
  ACCOUNT_LOCKED: HttpStatus.LOCKED,
  EMAIL_TAKEN: HttpStatus.CONFLICT,
  FORBIDDEN: HttpStatus.FORBIDDEN,
  NOT_FOUND: HttpStatus.NOT_FOUND,
  CONFLICT: HttpStatus.CONFLICT,
  INSUFFICIENT_STOCK: HttpStatus.CONFLICT,
  UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
  INTERNAL: HttpStatus.INTERNAL_SERVER_ERROR,
};

export const httpStatusForRpcError = (code: RpcErrorCode): HttpStatus =>
  STATUS_BY_CODE[code];

/** Petición/respuesta sobre RabbitMQ (direct reply-to) con timeout y errores traducidos a HTTP. */
@Injectable()
export class RpcClient {
  private readonly logger = new Logger(RpcClient.name);

  constructor(
    private readonly amqp: AmqpConnection,
    private readonly actorToken: ActorTokenContext,
  ) {}

  async call<T>(
    routingKey: string,
    payload: object,
    correlationId?: string,
    timeoutMs = RPC_TIMEOUT_MS,
  ): Promise<T> {
    let result: RpcResult<T>;
    try {
      result = await this.amqp.request<RpcResult<T>>({
        exchange: EXCHANGES.RPC,
        routingKey,
        payload,
        timeout: timeoutMs,
        // Si nadie la atiende a tiempo, RabbitMQ la descarta: nadie procesará una petición que ya expiró.
        expiration: timeoutMs,
        headers: this.headers(correlationId),
      });
    } catch (error: unknown) {
      this.logger.error({
        msg: 'RPC sin respuesta',
        routingKey,
        correlationId,
        err: error,
      });
      throw new ServiceUnavailableException(
        'Servicio no disponible, intenta de nuevo',
      );
    }

    if (!result.ok) {
      throw new HttpException(
        {
          statusCode: httpStatusForRpcError(result.error.code),
          code: result.error.code,
          message: result.error.message,
        },
        httpStatusForRpcError(result.error.code),
      );
    }
    return result.data;
  }

  /**
   * correlationId para el trazado y el token del usuario para la identidad
   * firmada: el servicio que recibe lo verifica y lo compara con el `actor`.
   */
  private headers(correlationId?: string): Record<string, string> {
    const token = this.actorToken.current;
    return {
      ...(correlationId
        ? { [MESSAGE_HEADERS.CORRELATION_ID]: correlationId }
        : {}),
      ...(token ? { [MESSAGE_HEADERS.ACTOR_TOKEN]: token } : {}),
    };
  }
}
