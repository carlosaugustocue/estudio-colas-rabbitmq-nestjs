import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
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
import { ordersEnvSchema, type OrdersEnv } from './config/orders.env.js';
import { AddressesService } from './domain/addresses.service.js';
import { CheckoutSagaService } from './domain/checkout-saga.service.js';
import { FulfillmentService } from './domain/fulfillment.service.js';
import { OrdersService } from './domain/orders.service.js';
import { ORDERS_PORTS } from './domain/ports.js';
import type { ShippingRates } from './domain/shipping.js';
import { DrizzleOrdersRepository } from './infrastructure/database/drizzle-orders.repository.js';
import * as schema from './infrastructure/database/schema.js';
import {
  ORDERS_CATALOG_BOOKS_QUEUE,
  OrdersCatalogBooksConsumer,
} from './infrastructure/messaging/catalog-books.consumer.js';
import {
  CHECKOUT_SAGA_QUEUE,
  CheckoutSagaConsumer,
} from './infrastructure/messaging/checkout-saga.consumer.js';
import { OrdersRpcHandlers } from './infrastructure/messaging/orders-rpc.handlers.js';
import { RabbitPromotionsClient } from './infrastructure/messaging/rabbit-promotions.client.js';
import {
  PAYMENT_DEADLINES_QUEUE,
  PAYMENT_DEADLINE_TIMERS_QUEUE,
  RabbitSagaMessenger,
} from './infrastructure/messaging/rabbit-saga.messenger.js';

const CONSUMER_QUEUES = [
  ORDERS_CATALOG_BOOKS_QUEUE,
  CHECKOUT_SAGA_QUEUE,
  PAYMENT_DEADLINES_QUEUE,
];

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: createEnvValidator(ordersEnvSchema),
    }),
    createLoggerModule('orders'),
    MessagingModule.forService({
      service: 'orders',
      consumerQueues: CONSUMER_QUEUES,
      timerQueues: [
        {
          queue: PAYMENT_DEADLINE_TIMERS_QUEUE,
          target: PAYMENT_DEADLINES_QUEUE,
          delaySecondsEnv: 'ORDERS_PAYMENT_TIMEOUT_SECONDS',
        },
      ],
    }),
    OutboxMessagingModule.forService(),
    DeadLettersModule.forService({
      service: 'orders',
      queues: CONSUMER_QUEUES,
    }),
    PostgresModule.forService({ service: 'orders', schema }),
    TerminusModule,
  ],
  controllers: [ServiceHealthController],
  providers: [
    OrdersService,
    AddressesService,
    FulfillmentService,
    CheckoutSagaService,
    {
      provide: ORDERS_PORTS.SHIPPING_RATES,
      inject: [ConfigService],
      useFactory: (config: ConfigService<OrdersEnv, true>): ShippingRates => ({
        originCity: config.get('SHIPPING_ORIGIN_CITY', { infer: true }),
        localCents: config.get('SHIPPING_LOCAL_CENTS', { infer: true }),
        nationalCents: config.get('SHIPPING_NATIONAL_CENTS', { infer: true }),
      }),
    },
    OrdersRpcHandlers,
    { provide: ORDERS_PORTS.PROMOTIONS, useClass: RabbitPromotionsClient },
    OrdersCatalogBooksConsumer,
    CheckoutSagaConsumer,
    { provide: ORDERS_PORTS.REPOSITORY, useClass: DrizzleOrdersRepository },
    { provide: ORDERS_PORTS.MESSENGER, useClass: RabbitSagaMessenger },
  ],
})
export class OrdersModule {}
