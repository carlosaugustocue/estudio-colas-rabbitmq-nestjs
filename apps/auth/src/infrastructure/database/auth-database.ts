import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DATABASE } from '@bookstore/common';
import type * as schema from './schema.js';

export type AuthDatabase = NodePgDatabase<typeof schema>;

/** Instancia Drizzle de auth (la registra PostgresModule de @bookstore/common). */
export const AUTH_DB = DATABASE;
