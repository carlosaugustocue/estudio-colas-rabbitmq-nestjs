import { Injectable } from '@nestjs/common';
import { MailError, Mailer } from '@nestjs/mail';
import {
  PermanentDeliveryError,
  type EmailDraft,
  type MailSender,
} from '../../domain/ports.js';
import { renderEmail } from './email-layout.js';

/**
 * Adaptador sobre @nestjs/mail. Sin reintentos propios (`retry: false`): los
 * hace la cola (1 s, 5 s, 30 s y luego DLQ), así un correo pendiente no
 * bloquea al consumidor esperando.
 */
@Injectable()
export class NestMailSender implements MailSender {
  constructor(private readonly mailer: Mailer) {}

  async send(email: EmailDraft, idempotencyKey: string): Promise<void> {
    try {
      await this.mailer.send({
        to: email.to,
        subject: email.subject,
        html: renderEmail(email),
        idempotencyKey,
        retry: false,
      });
    } catch (error: unknown) {
      if (error instanceof MailError && error.permanent) {
        throw new PermanentDeliveryError(error.message);
      }
      throw error;
    }
  }
}
