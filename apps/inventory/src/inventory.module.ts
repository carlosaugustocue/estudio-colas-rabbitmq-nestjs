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
import {
  DeadLettersModule,
  MessagingModule,
  OutboxMessagingModule,
} from '@bookstore/messaging';
import { inventoryEnvSchema } from './config/inventory.env.js';
import { InventoryService } from './domain/inventory.service.js';
import { ReservationsService } from './domain/reservations.service.js';
import { INVENTORY_PORTS } from './domain/ports.js';
import { DrizzleInventoryRepository } from './infrastructure/database/drizzle-inventory.repository.js';
import { DrizzleReservationsRepository } from './infrastructure/database/drizzle-reservations.repository.js';
import * as schema from './infrastructure/database/schema.js';
import {
  CATALOG_BOOKS_QUEUE,
  CatalogBooksConsumer,
} from './infrastructure/messaging/catalog-books.consumer.js';
import {
  INVENTORY_COMMANDS_QUEUE,
  InventoryCommandsConsumer,
} from './infrastructure/messaging/inventory-commands.consumer.js';
import { InboxCleanupJob } from './infrastructure/jobs/inbox-cleanup.job.js';
import { InventoryRpcHandlers } from './infrastructure/messaging/inventory-rpc.handlers.js';
import { RabbitInventoryEventsPublisher } from './infrastructure/messaging/rabbit-inventory-events.publisher.js';

const CONSUMER_QUEUES = [CATALOG_BOOKS_QUEUE, INVENTORY_COMMANDS_QUEUE];

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: createEnvValidator(inventoryEnvSchema),
    }),
    createLoggerModule('inventory'),
    MessagingModule.forService({
      service: 'inventory',
      consumerQueues: CONSUMER_QUEUES,
    }),
    OutboxMessagingModule.forService(),
    DeadLettersModule.forService({
      service: 'inventory',
      queues: CONSUMER_QUEUES,
    }),
    PostgresModule.forService({ service: 'inventory', schema }),
    ScheduleModule.forRoot(),
    LocksModule.forRoot({ ttl: '60s' }),
    TerminusModule,
  ],
  controllers: [ServiceHealthController],
  providers: [
    InventoryService,
    ReservationsService,
    InventoryRpcHandlers,
    CatalogBooksConsumer,
    InventoryCommandsConsumer,
    InboxCleanupJob,
    PostgresLockStore,
    { provide: INVENTORY_PORTS.CLOCK, useValue: () => new Date() },
    {
      provide: INVENTORY_PORTS.RESERVATIONS,
      useClass: DrizzleReservationsRepository,
    },
    {
      provide: INVENTORY_PORTS.REPOSITORY,
      useClass: DrizzleInventoryRepository,
    },
    {
      provide: INVENTORY_PORTS.EVENTS,
      useClass: RabbitInventoryEventsPublisher,
    },
  ],
})
export class InventoryModule {}
