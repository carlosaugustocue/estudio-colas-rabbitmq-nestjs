import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { verifyWebhookSignature } from '@bookstore/common';
import {
  GATEWAY_SIGNATURE_HEADER,
  WEBHOOK_TOLERANCE_SECONDS,
  webhookEventSchema,
} from '@bookstore/contracts';
import { PaymentsService } from '../../domain/payments.service.js';

/**
 * La pasarela avisa aquí el resultado de cada cobro. Nadie puede fingir un
 * "pago aprobado": sin una firma HMAC válida y reciente, se responde 401.
 */
@Controller('webhooks')
export class GatewayWebhooksController {
  private readonly logger = new Logger(GatewayWebhooksController.name);

  constructor(
    private readonly payments: PaymentsService,
    private readonly config: ConfigService,
  ) {}

  @Post('payment-gateway')
  @HttpCode(HttpStatus.OK)
  async receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers(GATEWAY_SIGNATURE_HEADER) signature: string | undefined,
  ): Promise<{ received: true; outcome: string }> {
    // Se verifica el cuerpo exacto que llegó: re-serializar el JSON cambiaría los bytes.
    const rawBody = req.rawBody?.toString('utf8') ?? '';
    const check = verifyWebhookSignature(
      this.config.getOrThrow<string>('PAYMENT_WEBHOOK_SECRET'),
      signature,
      rawBody,
      Math.floor(Date.now() / 1000),
      WEBHOOK_TOLERANCE_SECONDS,
    );
    if (check !== 'valid') {
      this.logger.warn({ msg: 'Webhook con firma inválida', check });
      throw new UnauthorizedException('Firma inválida');
    }

    let json: unknown;
    try {
      json = JSON.parse(rawBody);
    } catch {
      throw new BadRequestException('JSON inválido');
    }
    const event = webhookEventSchema.safeParse(json);
    if (!event.success) {
      throw new BadRequestException('Evento con formato inválido');
    }

    const outcome = await this.payments.onGatewayEvent(event.data);
    this.logger.log({
      msg: 'Webhook de la pasarela procesado',
      eventId: event.data.id,
      type: event.data.type,
      outcome,
    });
    // 200 también para duplicados: así la pasarela deja de reintentar.
    return { received: true, outcome };
  }
}
