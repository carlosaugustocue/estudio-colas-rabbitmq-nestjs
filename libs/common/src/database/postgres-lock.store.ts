import { Inject, Injectable } from '@nestjs/common';
import {
  LocksStorage,
  type LockAcquireResult,
  type LockStore,
} from '@nestjs/locks';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { locks } from './locks.table.js';
import { DATABASE } from './postgres.module.js';

export { locks };

/**
 * Almacén de @nestjs/locks sobre Postgres: así un job programado
 * (`@OnOneInstance`) corre en una sola instancia aunque haya varias.
 * Cada operación es una sola sentencia atómica y usa el reloj de la base
 * de datos, no el de cada máquina.
 */
@Injectable()
export class PostgresLockStore implements LockStore {
  constructor(
    @Inject(DATABASE)
    private readonly db: NodePgDatabase<Record<string, unknown>>,
    storage: LocksStorage,
  ) {
    storage.registerSource(this);
  }

  async acquire(
    key: string,
    owner: string,
    ttl: number,
  ): Promise<LockAcquireResult> {
    const result = await this.db.execute<{ fencing_token: string }>(sql`
      insert into locks (key, owner, fencing_token, expires_at)
      values (${key}, ${owner}, 1, now() + ${ttl} * interval '1 millisecond')
      on conflict (key) do update
        set owner = excluded.owner,
            fencing_token = locks.fencing_token + 1,
            expires_at = excluded.expires_at
        where locks.expires_at <= now()
      returning fencing_token`);
    const row = result.rows[0];
    return row
      ? { acquired: true, fencingToken: Number(row.fencing_token) }
      : { acquired: false };
  }

  async renew(key: string, owner: string, ttl: number): Promise<boolean> {
    const result = await this.db.execute(sql`
      update locks set expires_at = now() + ${ttl} * interval '1 millisecond'
      where key = ${key} and owner = ${owner} and expires_at > now()`);
    return (result.rowCount ?? 0) > 0;
  }

  async release(key: string, owner: string): Promise<boolean> {
    // Solo libera el dueño, y si nadie más lo tomó tras vencer.
    const result = await this.db.execute(sql`
      delete from locks where key = ${key} and owner = ${owner}`);
    return (result.rowCount ?? 0) > 0;
  }
}
