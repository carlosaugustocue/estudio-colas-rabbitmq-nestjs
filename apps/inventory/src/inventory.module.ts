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
import { inventoryEnvSchema } from './config/inventory.env.js';
import { InventoryService } from './domain/inventory.service.js';
import { INVENTORY_PORTS } from './domain/ports.js';
import { DrizzleInventoryRepository } from './infrastructure/database/drizzle-inventory.repository.js';
import * as schema from './infrastructure/database/schema.js';
import {
  CATALOG_BOOKS_QUEUE,
  CatalogBooksConsumer,
} from './infrastructure/messaging/catalog-books.consumer.js';
import { InventoryRpcHandlers } from './infrastructure/messaging/inventory-rpc.handlers.js';
import { RabbitInventoryEventsPublisher } from './infrastructure/messaging/rabbit-inventory-events.publisher.js';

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
      deadLetterQueues: [CATALOG_BOOKS_QUEUE],
    }),
    PostgresModule.forService({ service: 'inventory', schema }),
    TerminusModule,
  ],
  controllers: [ServiceHealthController],
  providers: [
    InventoryService,
    InventoryRpcHandlers,
    CatalogBooksConsumer,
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
