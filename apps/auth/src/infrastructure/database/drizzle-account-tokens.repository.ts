import { Injectable } from '@nestjs/common';
import { TransactionContext } from '@bookstore/common';
import { and, count, eq, gt, gte, isNull } from 'drizzle-orm';
import type {
  AccountTokenPurpose,
  AccountTokensRepository,
} from '../../domain/ports.js';
import { type AuthDatabase } from './auth-database.js';
import { accountTokens } from './schema.js';

@Injectable()
export class DrizzleAccountTokensRepository implements AccountTokensRepository {
  constructor(private readonly transactions: TransactionContext) {}

  /** La transacción de la unidad de trabajo en curso, o la base si no hay. */
  private get db(): AuthDatabase {
    return this.transactions.db as unknown as AuthDatabase;
  }

  async issue(token: {
    userId: string;
    purpose: AccountTokenPurpose;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<void> {
    // Solo vale el último enlace: los anteriores sin usar quedan invalidados.
    await this.db
      .update(accountTokens)
      .set({ usedAt: token.now })
      .where(
        and(
          eq(accountTokens.userId, token.userId),
          eq(accountTokens.purpose, token.purpose),
          isNull(accountTokens.usedAt),
        ),
      );
    await this.db.insert(accountTokens).values({
      userId: token.userId,
      purpose: token.purpose,
      tokenHash: token.tokenHash,
      expiresAt: token.expiresAt,
    });
  }

  async consume(
    tokenHash: string,
    purpose: AccountTokenPurpose,
    now: Date,
  ): Promise<string | null> {
    const [row] = await this.db
      .update(accountTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(accountTokens.tokenHash, tokenHash),
          eq(accountTokens.purpose, purpose),
          isNull(accountTokens.usedAt),
          gt(accountTokens.expiresAt, now),
        ),
      )
      .returning({ userId: accountTokens.userId });
    return row?.userId ?? null;
  }

  async countIssuedSince(
    userId: string,
    purpose: AccountTokenPurpose,
    since: Date,
  ): Promise<number> {
    const [row] = await this.db
      .select({ value: count() })
      .from(accountTokens)
      .where(
        and(
          eq(accountTokens.userId, userId),
          eq(accountTokens.purpose, purpose),
          gte(accountTokens.createdAt, since),
        ),
      );
    return row?.value ?? 0;
  }
}
