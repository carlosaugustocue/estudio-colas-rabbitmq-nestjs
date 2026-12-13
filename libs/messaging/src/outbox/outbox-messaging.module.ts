import { Module, type DynamicModule } from '@nestjs/common';
import { OutboxModule, OutboxStorage } from '@nestjs/outbox';
import { PostgresOutboxStore, fromDrizzle } from '@nestjs/outbox/postgres';
import { DATABASE, type Database } from '@bookstore/common';
import { OutboxPublisher } from './outbox-publisher.service.js';
import { RabbitOutboxTransport } from './rabbit-outbox.transport.js';

/**
 * Outbox transaccional del servicio, sobre su propia base de datos:
 *   - las tablas viven en el esquema `nest_outbox` de la base del servicio
 *     (las crea su migración al arrancar; el rol del servicio es dueño de la base);
 *   - un relay sondea cada segundo (o al instante tras un commit), reclama un
 *     lote con un "lease" (varias instancias no se pisan) y lo entrega a RabbitMQ;
 *   - si RabbitMQ no acepta, reintenta con espera creciente (1 s → 5 min) hasta
 *     20 intentos y luego lo aparta en nest_outbox.dead_letters.
 *
 * Requiere `MessagingModule.forService` (AmqpConnection global) y
 * `PostgresModule.forService` (DATABASE y TransactionContext globales).
 */
@Module({})
export class OutboxMessagingModule {
  static forService(): DynamicModule {
    return {
      module: OutboxMessagingModule,
      imports: [
        OutboxModule.forRootAsync({
          transports: { rabbitmq: RabbitOutboxTransport },
          useFactory: () => ({
            relay: { pollInterval: '1s' },
          }),
        }),
      ],
      providers: [
        {
          provide: PostgresOutboxStore,
          inject: [DATABASE, OutboxStorage],
          useFactory: (db: Database, storage: OutboxStorage) =>
            new PostgresOutboxStore(
              // migrate: crea/actualiza el esquema nest_outbox al arrancar, bajo
              // un advisory lock (varias instancias a la vez migran una sola vez).
              { executor: fromDrizzle(db), migrate: true },
              storage,
            ),
        },
        OutboxPublisher,
      ],
      exports: [OutboxPublisher],
    };
  }
}
