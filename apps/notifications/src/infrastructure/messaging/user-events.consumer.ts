import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  USER_EVENTS,
  accountLinkRequestedSchema,
  passwordChangedSchema,
  userRegisteredSchema,
} from '@bookstore/contracts';
import {
  MessageConsumer,
  quorumQueueWithDeadLetter,
  traceFrom,
} from '@bookstore/messaging';
import {
  emailVerification,
  passwordChanged,
  passwordReset,
  welcome,
} from '../../domain/content.js';
import { NotificationsService } from '../../domain/notifications.service.js';
import type { NotificationsEnv } from '../../config/notifications.env.js';

export const NOTIFICATIONS_USER_EVENTS_QUEUE = 'notifications.user-events';
export const NOTIFICATIONS_ACCOUNT_LINKS_QUEUE = 'notifications.account-links';
export const NOTIFICATIONS_PASSWORD_CHANGED_QUEUE =
  'notifications.password-changed';

/**
 * Eventos de cuenta → aviso y correo: bienvenida (con el enlace para confirmar
 * el email), nuevo enlace de confirmación, restablecer contraseña y aviso de
 * contraseña cambiada. Los enlaces solo van en el correo, nunca en la bandeja.
 */
@Injectable()
export class UserEventsConsumer {
  private readonly logger = new Logger(UserEventsConsumer.name);

  private readonly appUrl: string;

  constructor(
    private readonly consumer: MessageConsumer,
    private readonly notifications: NotificationsService,
    config: ConfigService<NotificationsEnv, true>,
  ) {
    this.appUrl = config.get('APP_PUBLIC_URL', { infer: true });
  }

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: USER_EVENTS.REGISTERED,
    queue: NOTIFICATIONS_USER_EVENTS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(NOTIFICATIONS_USER_EVENTS_QUEUE),
  })
  handle(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    return this.consumer.consume({
      logger: this.logger,
      queue: NOTIFICATIONS_USER_EVENTS_QUEUE,
      message: msg,
      schema: userRegisteredSchema,
      payload,
      handler: (user, meta) =>
        this.notifications.deliver(
          { ...welcome(user, this.appUrl), sourceMessageId: meta.messageId },
          traceFrom(meta),
        ),
    });
  }

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: [
      USER_EVENTS.EMAIL_VERIFICATION_REQUESTED,
      USER_EVENTS.PASSWORD_RESET_REQUESTED,
    ],
    queue: NOTIFICATIONS_ACCOUNT_LINKS_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(NOTIFICATIONS_ACCOUNT_LINKS_QUEUE),
  })
  handleLink(payload: unknown, msg: ConsumeMessage): Promise<Nack | undefined> {
    const build =
      msg.fields.routingKey === USER_EVENTS.PASSWORD_RESET_REQUESTED
        ? passwordReset
        : emailVerification;
    return this.consumer.consume({
      logger: this.logger,
      queue: NOTIFICATIONS_ACCOUNT_LINKS_QUEUE,
      message: msg,
      schema: accountLinkRequestedSchema,
      payload,
      handler: (request, meta) =>
        this.notifications.deliver(
          { ...build(request, this.appUrl), sourceMessageId: meta.messageId },
          traceFrom(meta),
        ),
    });
  }

  @RabbitSubscribe({
    exchange: EXCHANGES.EVENTS,
    routingKey: USER_EVENTS.PASSWORD_CHANGED,
    queue: NOTIFICATIONS_PASSWORD_CHANGED_QUEUE,
    queueOptions: quorumQueueWithDeadLetter(
      NOTIFICATIONS_PASSWORD_CHANGED_QUEUE,
    ),
  })
  handlePasswordChanged(
    payload: unknown,
    msg: ConsumeMessage,
  ): Promise<Nack | undefined> {
    return this.consumer.consume({
      logger: this.logger,
      queue: NOTIFICATIONS_PASSWORD_CHANGED_QUEUE,
      message: msg,
      schema: passwordChangedSchema,
      payload,
      handler: (change, meta) =>
        this.notifications.deliver(
          { ...passwordChanged(change), sourceMessageId: meta.messageId },
          traceFrom(meta),
        ),
    });
  }
}
