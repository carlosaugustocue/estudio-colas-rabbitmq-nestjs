import { createHash, timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import {
  IDEMPOTENCY_KEY_HEADER,
  createChargeSchema,
  createRefundSchema,
  tokenizeCardSchema,
  type Charge,
  type CreateChargeRequest,
  type CreateRefundRequest,
  type Refund,
  type TokenizeCardRequest,
} from '@bookstore/contracts';
import {
  GatewaySimulatorService,
  type TokenResponse,
} from './gateway-simulator.service.js';

const sha256 = (text: string): Buffer =>
  createHash('sha256').update(text).digest();

@Controller('v1')
export class GatewaySimulatorController {
  constructor(
    private readonly simulator: GatewaySimulatorService,
    private readonly config: ConfigService,
  ) {}

  /** Lo llama el navegador del cliente (aquí, el script de prueba), no nuestros servicios. */
  @Post('tokens')
  tokenize(
    @Body({ schema: tokenizeCardSchema }) card: TokenizeCardRequest,
  ): TokenResponse {
    return this.simulator.tokenize(card);
  }

  @Post('charges')
  async createCharge(
    @Headers('authorization') authorization: string | undefined,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey: string | undefined,
    @Body({ schema: createChargeSchema }) request: CreateChargeRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Charge> {
    this.authorize(authorization);
    const key = this.requireIdempotencyKey(idempotencyKey);
    const { created, charge } = await this.simulator.createCharge(key, request);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return charge;
  }

  @Post('refunds')
  createRefund(
    @Headers('authorization') authorization: string | undefined,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey: string | undefined,
    @Body({ schema: createRefundSchema }) request: CreateRefundRequest,
    @Res({ passthrough: true }) res: Response,
  ): Refund {
    this.authorize(authorization);
    const key = this.requireIdempotencyKey(idempotencyKey);
    const { created, refund } = this.simulator.createRefund(key, request);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return refund;
  }

  @Get('refunds/:id')
  getRefund(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ): Refund {
    this.authorize(authorization);
    return this.simulator.getRefund(id);
  }

  private requireIdempotencyKey(key: string | undefined): string {
    if (!key || !/^[A-Za-z0-9-]{8,100}$/.test(key)) {
      throw new HttpException(
        { error: 'idempotency_key_required', message: 'Falta Idempotency-Key' },
        HttpStatus.BAD_REQUEST,
      );
    }
    return key;
  }

  @Get('charges/:id')
  getCharge(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ): Charge {
    this.authorize(authorization);
    return this.simulator.getCharge(id);
  }

  /** Clave secreta del comercio. Se comparan hashes en tiempo constante. */
  private authorize(header: string | undefined): void {
    const expected = `Bearer ${this.config.getOrThrow<string>('PAYMENT_GATEWAY_API_KEY')}`;
    if (!header || !timingSafeEqual(sha256(header), sha256(expected))) {
      throw new HttpException(
        { error: 'unauthorized', message: 'Clave de API inválida' },
        HttpStatus.UNAUTHORIZED,
      );
    }
  }
}
