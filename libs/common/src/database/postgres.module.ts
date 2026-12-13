import { join } from 'node:path';
import {
  Inject,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { ServiceName } from '@bookstore/contracts';
import { DATABASE } from './database.token.js';
import { TransactionContext, UNIT_OF_WORK } from './transaction-context.js';

export { DATABASE };

const POOL = Symbol('PG_POOL');

const POOL_SIZE = 10;

export interface PostgresModuleOptions {
  /** Define el usuario (`<svc>_svc`), la base (`<svc>_db`) y las variables `<SVC>_DB_PASSWORD` / `<SVC>_MIGRATIONS_DIR`. */
  service: Exclude<ServiceName, 'gateway'>;
  schema: Record<string, unknown>;
}

/**
 * Conexión a la base de datos propia del servicio. Cada servicio entra con
 * su usuario, que no puede conectarse a las bases de los demás. Aplica las
 * migraciones pendientes al arrancar.
 */
@Module({})
export class PostgresModule implements OnApplicationShutdown {
  constructor(@Inject(POOL) private readonly pool: pg.Pool) {}

  static forService(options: PostgresModuleOptions): DynamicModule {
    const { service, schema } = options;
    const prefix = service.toUpperCase();
    return {
      module: PostgresModule,
      global: true,
      providers: [
        {
          provide: POOL,
          inject: [ConfigService],
          useFactory: (config: ConfigService): pg.Pool =>
            new pg.Pool({
              host: config.getOrThrow<string>('POSTGRES_HOST'),
              port: config.getOrThrow<number>('POSTGRES_PORT'),
              user: `${service}_svc`,
              database: `${service}_db`,
              password: config.getOrThrow<string>(`${prefix}_DB_PASSWORD`),
              max: POOL_SIZE,
            }),
        },
        {
          provide: DATABASE,
          inject: [POOL, ConfigService],
          useFactory: async (pool: pg.Pool, config: ConfigService) => {
            const db = drizzle(pool, { schema });
            const migrationsFolder = join(
              process.cwd(),
              config.getOrThrow<string>(`${prefix}_MIGRATIONS_DIR`),
            );
            await migrate(db, { migrationsFolder });
            new Logger('Database').log('Migraciones aplicadas');
            return db;
          },
        },
        // La transacción "ambiental": los repositorios la leen y el dominio
        // la usa como unidad de trabajo (puerto UNIT_OF_WORK).
        TransactionContext,
        { provide: UNIT_OF_WORK, useExisting: TransactionContext },
      ],
      exports: [DATABASE, TransactionContext, UNIT_OF_WORK],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
