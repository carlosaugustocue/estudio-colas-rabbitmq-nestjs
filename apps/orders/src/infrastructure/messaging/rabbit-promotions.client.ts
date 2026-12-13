import { Injectable, Logger } from '@nestjs/common';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import {
  EXCHANGES,
  PROMOTIONS_RPC,
  type Quote,
  type QuoteRequest,
  type ReservePromotionsRequest,
  type RpcResult,
} from '@bookstore/contracts';
import type { PricingOutcome, PromotionsPricing } from '../../domain/ports.js';

/**
 * El cliente está esperando su carrito o su checkout: si promotions no
 * responde en este tiempo, se trata como no disponible.
 */
const PROMOTIONS_TIMEOUT_MS = 3_000;

/** Errores de promotions que no son culpa de la petición: se tratan como "no disponible". */
const SERVER_SIDE = new Set(['UNAVAILABLE', 'INTERNAL']);

/** orders → promotions por RPC (direct reply-to), con timeout. */
@Injectable()
export class RabbitPromotionsClient implements PromotionsPricing {
  private readonly logger = new Logger(RabbitPromotionsClient.name);

  constructor(private readonly amqp: AmqpConnection) {}

  quote(request: QuoteRequest): Promise<PricingOutcome> {
    return this.call(PROMOTIONS_RPC.QUOTE, request);
  }

  reserve(request: ReservePromotionsRequest): Promise<PricingOutcome> {
    return this.call(PROMOTIONS_RPC.RESERVE, request);
  }

  private async call(
    routingKey: string,
    payload: QuoteRequest,
  ): Promise<PricingOutcome> {
    let result: RpcResult<Quote>;
    try {
      result = await this.amqp.request<RpcResult<Quote>>({
        exchange: EXCHANGES.RPC,
        routingKey,
        payload,
        timeout: PROMOTIONS_TIMEOUT_MS,
        // Si nadie la atiende a tiempo, RabbitMQ la descarta.
        expiration: PROMOTIONS_TIMEOUT_MS,
      });
    } catch (error: unknown) {
      this.logger.warn({
        msg: 'promotions no respondió',
        routingKey,
        err: error,
      });
      return { kind: 'unavailable' };
    }
    if (result.ok) {
      return { kind: 'ok', quote: result.data };
    }
    if (SERVER_SIDE.has(result.error.code)) {
      this.logger.warn({
        msg: 'promotions falló',
        routingKey,
        code: result.error.code,
      });
      return { kind: 'unavailable' };
    }
    return { kind: 'rejected', message: result.error.message };
  }
}
