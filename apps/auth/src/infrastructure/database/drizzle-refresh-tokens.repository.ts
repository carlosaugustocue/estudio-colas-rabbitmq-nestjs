import { Injectable } from '@nestjs/common';
import { TransactionContext } from '@bookstore/common';
import { and, eq, isNull } from 'drizzle-orm';
import type {
  RefreshTokenRecord,
  RefreshTokenRepository,
} from '../../domain/ports.js';
import { type AuthDatabase } from './auth-database.js';
import { refreshTokens } from './schema.js';

@Injectable()
export class DrizzleRefreshTokensRepository implements RefreshTokenRepository {
  constructor(private readonly transactions: TransactionContext) {}

  /** La transacción de la unidad de trabajo en curso, o la base si no hay. */
  private get db(): AuthDatabase {
    return this.transactions.db as unknown as AuthDatabase;
  }

  async create(token: {
    userId: string;
    tokenHash: string;
    familyId: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.db.insert(refreshTokens).values(token);
  }

  async findByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const row = await this.db.query.refreshTokens.findFirst({
      where: eq(refreshTokens.tokenHash, tokenHash),
      columns: {
        id: true,
        userId: true,
        familyId: true,
        expiresAt: true,
        revokedAt: true,
      },
    });
    return row ?? null;
  }

  /** UPDATE condicional: si dos peticiones usan el mismo token a la vez, solo una gana. */
  async revokeIfActive(id: string, at: Date): Promise<boolean> {
    const updated = await this.db
      .update(refreshTokens)
      .set({ revokedAt: at })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.revokedAt)))
      .returning({ id: refreshTokens.id });
    return updated.length === 1;
  }

  async revokeFamily(familyId: string, at: Date): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ revokedAt: at })
      .where(
        and(
          eq(refreshTokens.familyId, familyId),
          isNull(refreshTokens.revokedAt),
        ),
      );
  }

  async revokeAllForUser(userId: string, at: Date): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ revokedAt: at })
      .where(
        and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)),
      );
  }
}
