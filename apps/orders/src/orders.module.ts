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
import { ordersEnvSchema } from './config/orders.env.js';
import { CheckoutSagaService } from './domain/checkout-saga.service.js';
import { OrdersService } from './domain/orders.service.js';
import { ORDERS_PORTS } from './domain/ports.js';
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
import { RabbitSagaMessenger } from './infrastructure/messaging/rabbit-saga.messenger.js';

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
      deadLetterQueues: [ORDERS_CATALOG_BOOKS_QUEUE, CHECKOUT_SAGA_QUEUE],
    }),
    PostgresModule.forService({ service: 'orders', schema }),
    TerminusModule,
  ],
  controllers: [ServiceHealthController],
  providers: [
    OrdersService,
    CheckoutSagaService,
    OrdersRpcHandlers,
    OrdersCatalogBooksConsumer,
    CheckoutSagaConsumer,
    { provide: ORDERS_PORTS.REPOSITORY, useClass: DrizzleOrdersRepository },
    { provide: ORDERS_PORTS.MESSENGER, useClass: RabbitSagaMessenger },
  ],
})
export class OrdersModule {}
