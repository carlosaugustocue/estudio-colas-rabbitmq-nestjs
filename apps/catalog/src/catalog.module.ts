import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TerminusModule } from '@nestjs/terminus';
import {
  PostgresModule,
  ServiceHealthController,
  createEnvValidator,
  createLoggerModule,
} from '@bookstore/common';
import { MessagingModule, OutboxMessagingModule } from '@bookstore/messaging';
import { catalogEnvSchema } from './config/catalog.env.js';
import { CatalogService } from './domain/catalog.service.js';
import { CATALOG_PORTS } from './domain/ports.js';
import { DrizzleBooksRepository } from './infrastructure/database/drizzle-books.repository.js';
import * as schema from './infrastructure/database/schema.js';
import { CatalogRpcHandlers } from './infrastructure/messaging/catalog-rpc.handlers.js';
import { RabbitCatalogEventsPublisher } from './infrastructure/messaging/rabbit-catalog-events.publisher.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: createEnvValidator(catalogEnvSchema),
    }),
    createLoggerModule('catalog'),
    MessagingModule.forService({ service: 'catalog' }),
    OutboxMessagingModule.forService(),
    PostgresModule.forService({ service: 'catalog', schema }),
    TerminusModule,
  ],
  controllers: [ServiceHealthController],
  providers: [
    CatalogService,
    CatalogRpcHandlers,
    { provide: CATALOG_PORTS.BOOKS, useClass: DrizzleBooksRepository },
    { provide: CATALOG_PORTS.EVENTS, useClass: RabbitCatalogEventsPublisher },
  ],
})
export class CatalogModule {}
