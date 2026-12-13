import { describe, expect, it, vi } from 'vitest';
import { TransactionContext, type Database } from './transaction-context.js';

/** Base falsa: `transaction()` pasa un tx propio y propaga errores (= rollback). */
function fakeDatabase() {
  const tx = { kind: 'tx' };
  const root = {
    kind: 'root',
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx)),
  };
  return { root, tx, ctx: new TransactionContext(root as unknown as Database) };
}

describe('TransactionContext', () => {
  it('fuera de run() usa la base; dentro, la transacción', async () => {
    const { root, tx, ctx } = fakeDatabase();
    expect(ctx.db).toBe(root);
    expect(ctx.current).toBeUndefined();
    await ctx.run(async () => {
      expect(ctx.db).toBe(tx);
      expect(ctx.current).toBe(tx);
    });
    expect(ctx.db).toBe(root);
  });

  it('un run() anidado se une a la transacción de fuera', async () => {
    const { root, ctx } = fakeDatabase();
    await ctx.run(() => ctx.run(async () => 'dentro'));
    expect(root.transaction).toHaveBeenCalledTimes(1);
  });

  it('devuelve el resultado del trabajo', async () => {
    const { ctx } = fakeDatabase();
    await expect(ctx.run(async () => 42)).resolves.toBe(42);
  });

  it('afterCommit corre solo después de confirmar', async () => {
    const { ctx } = fakeDatabase();
    const hook = vi.fn();
    await ctx.run(async () => {
      ctx.afterCommit(hook);
      expect(hook).not.toHaveBeenCalled();
    });
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('afterCommit no corre si la transacción se revierte', async () => {
    const { ctx } = fakeDatabase();
    const hook = vi.fn();
    await expect(
      ctx.run(async () => {
        ctx.afterCommit(hook);
        throw new Error('falla');
      }),
    ).rejects.toThrow('falla');
    expect(hook).not.toHaveBeenCalled();
  });

  it('afterCommit fuera de una transacción corre de inmediato', () => {
    const { ctx } = fakeDatabase();
    const hook = vi.fn();
    ctx.afterCommit(hook);
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('transacciones concurrentes no se mezclan', async () => {
    const txs = [{ n: 1 }, { n: 2 }];
    let i = 0;
    const root = {
      transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn(txs[i++]),
    };
    const ctx = new TransactionContext(root as unknown as Database);
    const seen: unknown[] = [];
    await Promise.all([
      ctx.run(async () => {
        await new Promise((r) => setTimeout(r, 5));
        seen.push(ctx.current);
      }),
      ctx.run(async () => {
        seen.push(ctx.current);
      }),
    ]);
    expect(seen).toEqual([txs[1], txs[0]]);
  });
});
