import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { signWebhook } from '@bookstore/common';
import {
  GATEWAY_SIGNATURE_HEADER,
  type WebhookEvent,
} from '@bookstore/contracts';

const MAX_ATTEMPTS = 4;
const FIRST_RETRY_MS = 500;
const REQUEST_TIMEOUT_MS = 5_000;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Envía los webhooks firmados con HMAC. Si el comercio no responde 2xx, lo
 * reintenta con espera creciente (500 ms, 1 s, 2 s), como las pasarelas reales.
 */
@Injectable()
export class WebhookSender {
  private readonly logger = new Logger(WebhookSender.name);

  constructor(private readonly config: ConfigService) {}

  async send(event: WebhookEvent): Promise<boolean> {
    const url = this.config.getOrThrow<string>('PAYMENTS_WEBHOOK_URL');
    const secret = this.config.getOrThrow<string>('PAYMENT_WEBHOOK_SECRET');
    const body = JSON.stringify(event);

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            // Se firma en cada intento: la marca de tiempo es la del envío.
            [GATEWAY_SIGNATURE_HEADER]: signWebhook(
              secret,
              body,
              Math.floor(Date.now() / 1000),
            ),
          },
          body,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (response.ok) {
          this.logger.log({
            msg: 'Webhook entregado',
            eventId: event.id,
            type: event.type,
            attempt,
          });
          return true;
        }
        this.logger.warn({
          msg: 'Webhook rechazado',
          eventId: event.id,
          status: response.status,
          attempt,
        });
      } catch (error: unknown) {
        this.logger.warn({
          msg: 'Webhook sin respuesta',
          eventId: event.id,
          attempt,
          err: error,
        });
      }
      if (attempt < MAX_ATTEMPTS) {
        await delay(FIRST_RETRY_MS * 2 ** (attempt - 1));
      }
    }
    this.logger.error({
      msg: 'Webhook abandonado tras varios intentos',
      eventId: event.id,
    });
    return false;
  }
}
