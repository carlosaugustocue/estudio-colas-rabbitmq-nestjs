import {
  BadRequestException,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  PAYMENT_PROVIDERS,
  type PaymentProviderName,
} from '@bookstore/contracts';
import type { PaymentProviderRegistry } from '../../domain/payment-provider.js';
import { PaymentsService } from '../../domain/payments.service.js';
import { PAYMENTS_PORTS } from '../../domain/ports.js';

const isProvider = (value: string): value is PaymentProviderName =>
  (PAYMENT_PROVIDERS as readonly string[]).includes(value);

/**
 * Cada pasarela avisa en su propia ruta (/webhooks/wompi, /webhooks/stripe,
 * /webhooks/simulator) y su adaptador verifica la firma a su manera. Nadie
 * puede fingir un "pago aprobado": sin firma válida se responde 401. Una
 * pasarela que no está configurada no tiene ruta (404).
 */
@Controller('webhooks')
export class PaymentWebhooksController {
  private readonly logger = new Logger(PaymentWebhooksController.name);

  constructor(
    private readonly payments: PaymentsService,
    @Inject(PAYMENTS_PORTS.PROVIDERS)
    private readonly providers: PaymentProviderRegistry,
  ) {}

  @Post(':provider')
  @HttpCode(HttpStatus.OK)
  async receive(
    @Param('provider') name: string,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<{ received: true; outcomes: string[] }> {
    const provider = isProvider(name) ? this.providers.get(name) : null;
    if (!provider) {
      throw new NotFoundException();
    }
    if (!req.rawBody) {
      throw new BadRequestException('Cuerpo vacío');
    }
    // Se verifica el cuerpo exacto que llegó: re-serializar el JSON cambiaría los bytes.
    const verification = provider.parseWebhook({
      rawBody: req.rawBody.toString('utf8'),
      headers: headersOf(req),
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    if (verification.kind === 'invalid') {
      this.logger.warn({
        msg: 'Webhook con firma inválida',
        provider: name,
        reason: verification.reason,
      });
      throw new UnauthorizedException('Firma inválida');
    }

    const outcomes: string[] = [];
    for (const notification of verification.notifications) {
      const outcome = await this.payments.onNotification(notification);
      outcomes.push(outcome);
      this.logger.log({
        msg: 'Webhook de la pasarela procesado',
        provider: name,
        eventId: notification.eventId,
        type: notification.type,
        outcome,
      });
    }
    // 200 también para duplicados y eventos que no nos interesan: así la pasarela deja de reintentar.
    return { received: true, outcomes };
  }
}

function headersOf(req: Request): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    result[key.toLowerCase()] = Array.isArray(value) ? value.join(',') : value;
  }
  return result;
}
