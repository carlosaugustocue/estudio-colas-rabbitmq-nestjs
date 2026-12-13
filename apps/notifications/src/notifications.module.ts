import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MailModule, SmtpTransport } from '@nestjs/mail';
import { TerminusModule } from '@nestjs/terminus';
import {
  PostgresModule,
  ServiceHealthController,
  createEnvValidator,
  createLoggerModule,
} from '@bookstore/common';
import {
  DeadLettersModule,
  MessagingModule,
  OutboxMessagingModule,
} from '@bookstore/messaging';
import {
  notificationsEnvSchema,
  type NotificationsEnv,
} from './config/notifications.env.js';
import { NotificationsService } from './domain/notifications.service.js';
import { NOTIFICATIONS_PORTS } from './domain/ports.js';
import { DrizzleNotificationsRepository } from './infrastructure/database/drizzle-notifications.repository.js';
import * as schema from './infrastructure/database/schema.js';
import { NestMailSender } from './infrastructure/mail/nest-mail.sender.js';
import { NotificationsRpcHandlers } from './infrastructure/messaging/notifications-rpc.handlers.js';
import {
  NOTIFICATIONS_OPS_ALERTS_QUEUE,
  OpsAlertsConsumer,
} from './infrastructure/messaging/ops-alerts.consumer.js';
import {
  NOTIFICATIONS_ORDER_EVENTS_QUEUE,
  OrderEventsConsumer,
} from './infrastructure/messaging/order-events.consumer.js';
import { RabbitPushPublisher } from './infrastructure/messaging/rabbit-push.publisher.js';
import {
  NOTIFICATIONS_USER_EVENTS_QUEUE,
  UserEventsConsumer,
} from './infrastructure/messaging/user-events.consumer.js';

const CONSUMER_QUEUES = [
  NOTIFICATIONS_USER_EVENTS_QUEUE,
  NOTIFICATIONS_ORDER_EVENTS_QUEUE,
  NOTIFICATIONS_OPS_ALERTS_QUEUE,
];

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: createEnvValidator(notificationsEnvSchema),
    }),
    createLoggerModule('notifications'),
    MessagingModule.forService({
      service: 'notifications',
      consumerQueues: CONSUMER_QUEUES,
    }),
    OutboxMessagingModule.forService(),
    DeadLettersModule.forService({
      service: 'notifications',
      queues: CONSUMER_QUEUES,
    }),
    PostgresModule.forService({ service: 'notifications', schema }),
    MailModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<NotificationsEnv, true>) => {
        const user = config.get('SMTP_USER', { infer: true });
        const pass = config.get('SMTP_PASSWORD', { infer: true });
        return {
          transport: new SmtpTransport({
            host: config.get('SMTP_HOST', { infer: true }),
            port: config.get('SMTP_PORT', { infer: true }),
            startTls: config.get('SMTP_STARTTLS', { infer: true }),
            auth: user && pass ? { user, pass } : undefined,
            pool: true,
          }),
          from: config.get('MAIL_FROM', { infer: true }),
          retry: false,
        };
      },
    }),
    TerminusModule,
  ],
  controllers: [ServiceHealthController],
  providers: [
    NotificationsService,
    NotificationsRpcHandlers,
    UserEventsConsumer,
    OrderEventsConsumer,
    OpsAlertsConsumer,
    {
      provide: NOTIFICATIONS_PORTS.REPOSITORY,
      useClass: DrizzleNotificationsRepository,
    },
    { provide: NOTIFICATIONS_PORTS.PUSH, useClass: RabbitPushPublisher },
    { provide: NOTIFICATIONS_PORTS.MAIL, useClass: NestMailSender },
  ],
})
export class NotificationsModule {}
