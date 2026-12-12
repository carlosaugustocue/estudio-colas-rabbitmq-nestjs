import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TerminusModule } from '@nestjs/terminus';
import {
  PostgresModule,
  ServiceHealthController,
  createEnvValidator,
  createLoggerModule,
} from '@bookstore/common';
import { MessagingModule } from '@bookstore/messaging';
import { paymentsEnvSchema } from './config/payments.env.js';
import { PaymentsService } from './domain/payments.service.js';
import { PAYMENTS_PORTS } from './domain/ports.js';
import { DrizzlePaymentsRepository } from './infrastructure/database/drizzle-payments.repository.js';
import * as schema from './infrastructure/database/schema.js';
import { HttpPaymentGateway } from './infrastructure/gateway/http-payment-gateway.js';
import { GatewayWebhooksController } from './infrastructure/http/gateway-webhooks.controller.js';
import {
  PAYMENT_COMMANDS_QUEUE,
  PaymentCommandsConsumer,
} from './infrastructure/messaging/payment-commands.consumer.js';
import { RabbitPaymentsEventsPublisher } from './infrastructure/messaging/rabbit-payments-events.publisher.js';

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
      deadLetterQueues: [PAYMENT_COMMANDS_QUEUE],
    }),
    PostgresModule.forService({ service: 'payments', schema }),
    TerminusModule,
  ],
  controllers: [ServiceHealthController, GatewayWebhooksController],
  providers: [
    PaymentsService,
    PaymentCommandsConsumer,
    { provide: PAYMENTS_PORTS.REPOSITORY, useClass: DrizzlePaymentsRepository },
    { provide: PAYMENTS_PORTS.GATEWAY, useClass: HttpPaymentGateway },
    { provide: PAYMENTS_PORTS.EVENTS, useClass: RabbitPaymentsEventsPublisher },
  ],
})
export class PaymentsModule {}
