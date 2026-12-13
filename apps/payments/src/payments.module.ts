import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { LocksModule } from '@nestjs/locks';
import { ResilienceModule } from '@nestjs/resilience';
import { ScheduleModule } from '@nestjs/schedule';
import { TerminusModule } from '@nestjs/terminus';
import {
  PostgresLockStore,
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
import { paymentsEnvSchema } from './config/payments.env.js';
import { PaymentsService } from './domain/payments.service.js';
import { PAYMENTS_PORTS } from './domain/ports.js';
import { ReconciliationService } from './domain/reconciliation.service.js';
import { DrizzlePaymentsRepository } from './infrastructure/database/drizzle-payments.repository.js';
import * as schema from './infrastructure/database/schema.js';
import { PaymentWebhooksController } from './infrastructure/http/payment-webhooks.controller.js';
import { PaymentsJobs } from './infrastructure/jobs/payments-jobs.js';
import {
  PAYMENT_COMMANDS_QUEUE,
  PaymentCommandsConsumer,
} from './infrastructure/messaging/payment-commands.consumer.js';
import { PaymentsRpcHandlers } from './infrastructure/messaging/payments-rpc.handlers.js';
import { RabbitPaymentsEventsPublisher } from './infrastructure/messaging/rabbit-payments-events.publisher.js';
import { ConfiguredProviderRegistry } from './infrastructure/providers/provider-registry.js';

const CONSUMER_QUEUES = [PAYMENT_COMMANDS_QUEUE];

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: createEnvValidator(paymentsEnvSchema),
    }),
    createLoggerModule('payments'),
    MessagingModule.forService({
      service: 'payments',
      consumerQueues: CONSUMER_QUEUES,
    }),
    OutboxMessagingModule.forService(),
    DeadLettersModule.forService({
      service: 'payments',
      queues: CONSUMER_QUEUES,
    }),
    PostgresModule.forService({ service: 'payments', schema }),
    ResilienceModule.forRoot({}),
    ScheduleModule.forRoot(),
    LocksModule.forRoot({ ttl: '60s' }),
    TerminusModule,
  ],
  controllers: [ServiceHealthController, PaymentWebhooksController],
  providers: [
    PaymentsService,
    ReconciliationService,
    PaymentCommandsConsumer,
    PaymentsRpcHandlers,
    PaymentsJobs,
    PostgresLockStore,
    { provide: PAYMENTS_PORTS.REPOSITORY, useClass: DrizzlePaymentsRepository },
    { provide: PAYMENTS_PORTS.PROVIDERS, useClass: ConfiguredProviderRegistry },
    { provide: PAYMENTS_PORTS.EVENTS, useClass: RabbitPaymentsEventsPublisher },
  ],
})
export class PaymentsModule {}
