import { AsyncLocalStorage } from 'node:async_hooks';
import { Inject, Injectable } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DATABASE } from './database.token.js';

/** La base del servicio o una transacción abierta: Drizzle las usa igual. */
export type Database = NodePgDatabase<Record<string, unknown>>;

/**
 * Unidad de trabajo: lo que se haga dentro de `run()` se guarda todo o nada.
 * El dominio la usa para que "guardar el cambio" y "anunciarlo" (el evento en
 * el outbox) vayan en la misma transacción.
 */
export interface UnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;
}

/** Token del puerto `UnitOfWork` para los servicios de dominio. */
export const UNIT_OF_WORK = Symbol('UNIT_OF_WORK');

/** Para tests de dominio sin base de datos: ejecuta el trabajo tal cual. */
export const passthroughUnitOfWork: UnitOfWork = {
  run: (work) => work(),
};

interface Scope {
  tx: Database;
  afterCommit: (() => void)[];
}

/**
 * Transacción "ambiental" con AsyncLocalStorage. Dentro de `run()`, `db`
 * devuelve la transacción abierta, así que los repositorios participan sin
 * recibirla como parámetro; fuera, devuelve la base. Un `run()` anidado se une
 * a la transacción de fuera, y un `db.transaction()` dentro de ella abre un
 * savepoint (Drizzle), sin romper la atomicidad.
 */
@Injectable()
export class TransactionContext implements UnitOfWork {
  private readonly storage = new AsyncLocalStorage<Scope>();

  constructor(@Inject(DATABASE) private readonly root: Database) {}

  /** La transacción en curso o, si no hay, la base. */
  get db(): Database {
    return this.storage.getStore()?.tx ?? this.root;
  }

  /** La transacción en curso, o `undefined` fuera de `run()`. */
  get current(): Database | undefined {
    return this.storage.getStore()?.tx;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.storage.getStore()) {
      return work();
    }
    const afterCommit: (() => void)[] = [];
    const result = await this.root.transaction((tx) =>
      this.storage.run({ tx: tx as unknown as Database, afterCommit }, work),
    );
    for (const hook of afterCommit) {
      hook();
    }
    return result;
  }

  /**
   * Programa algo para después del commit (no corre si la transacción se
   * revierte). Fuera de una transacción, corre de inmediato.
   */
  afterCommit(hook: () => void): void {
    const scope = this.storage.getStore();
    if (scope) {
      scope.afterCommit.push(hook);
    } else {
      hook();
    }
  }
}
