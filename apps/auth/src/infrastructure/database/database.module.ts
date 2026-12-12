import { join } from 'node:path';
import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import * as schema from './schema.js';

export type AuthDatabase = NodePgDatabase<typeof schema>;

export const AUTH_DB = Symbol('AUTH_DB');
const AUTH_POOL = Symbol('AUTH_POOL');

@Global()
@Module({
  providers: [
    {
      provide: AUTH_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService): pg.Pool =>
        new pg.Pool({
          host: config.getOrThrow<string>('POSTGRES_HOST'),
          port: config.getOrThrow<number>('POSTGRES_PORT'),
          user: 'auth_svc',
          database: 'auth_db',
          password: config.getOrThrow<string>('AUTH_DB_PASSWORD'),
          max: 10,
        }),
    },
    {
      provide: AUTH_DB,
      inject: [AUTH_POOL, ConfigService],
      useFactory: async (
        pool: pg.Pool,
        config: ConfigService,
      ): Promise<AuthDatabase> => {
        const db = drizzle(pool, { schema });
        const migrationsFolder = join(
          process.cwd(),
          config.getOrThrow<string>('AUTH_MIGRATIONS_DIR'),
        );
        await migrate(db, { migrationsFolder });
        new Logger('AuthDatabase').log('Migraciones aplicadas');
        return db;
      },
    },
  ],
  exports: [AUTH_DB],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(AUTH_POOL) private readonly pool: pg.Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
