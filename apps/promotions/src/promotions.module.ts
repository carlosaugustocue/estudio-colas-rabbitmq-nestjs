import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { LocksModule } from '@nestjs/locks';
import { ScheduleModule } from '@nestjs/schedule';
import { TerminusModule } from '@nestjs/terminus';
import {
  PostgresLockStore,
  PostgresModule,
  ServiceHealthController,
  createEnvValidator,
  createLoggerModule,
} from '@bookstore/common';
import { DeadLettersModule, MessagingModule } from '@bookstore/messaging';
import { promotionsEnvSchema } from './config/promotions.env.js';
import { PricingService } from './domain/pricing.service.js';
import { PromotionsAdminService } from './domain/promotions-admin.service.js';
import { PROMOTIONS_PORTS } from './domain/ports.js';
import { DrizzlePromotionsRepository } from './infrastructure/database/drizzle-promotions.repository.js';
import * as schema from './infrastructure/database/schema.js';
import { StaleReservationsJob } from './infrastructure/jobs/stale-reservations.job.js';
import {
  PROMOTIONS_CATALOG_BOOKS_QUEUE,
  PromotionsCatalogBooksConsumer,
} from './infrastructure/messaging/catalog-books.consumer.js';
import {
  OrderEventsConsumer,
  PROMOTIONS_ORDER_EVENTS_QUEUE,
} from './infrastructure/messaging/order-events.consumer.js';
import {
  PROMOTIONS_COMMANDS_QUEUE,
  PromotionCommandsConsumer,
} from './infrastructure/messaging/promotion-commands.consumer.js';
import { PromotionsRpcHandlers } from './infrastructure/messaging/promotions-rpc.handlers.js';

const CONSUMER_QUEUES = [
  PROMOTIONS_CATALOG_BOOKS_QUEUE,
  PROMOTIONS_ORDER_EVENTS_QUEUE,
  PROMOTIONS_COMMANDS_QUEUE,
];

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: createEnvValidator(promotionsEnvSchema),
    }),
    createLoggerModule('promotions'),
    MessagingModule.forService({
      service: 'promotions',
      consumerQueues: CONSUMER_QUEUES,
    }),
    DeadLettersModule.forService({
      service: 'promotions',
      queues: CONSUMER_QUEUES,
    }),
    PostgresModule.forService({ service: 'promotions', schema }),
    ScheduleModule.forRoot(),
    LocksModule.forRoot({ ttl: '60s' }),
    TerminusModule,
  ],
  controllers: [ServiceHealthController],
  providers: [
    PricingService,
    PromotionsAdminService,
    PromotionsRpcHandlers,
    PromotionsCatalogBooksConsumer,
    OrderEventsConsumer,
    PromotionCommandsConsumer,
    StaleReservationsJob,
    PostgresLockStore,
    { provide: PROMOTIONS_PORTS.CLOCK, useValue: () => new Date() },
    {
      provide: PROMOTIONS_PORTS.REPOSITORY,
      useClass: DrizzlePromotionsRepository,
    },
  ],
})
export class PromotionsModule {}
