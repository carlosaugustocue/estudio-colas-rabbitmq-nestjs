import { Injectable } from '@nestjs/common';
import { and, count, eq, isNull } from 'drizzle-orm';
import { isUniqueViolation, TransactionContext } from '@bookstore/common';
import type { Role } from '@bookstore/contracts';
import {
  EmailTakenError,
  type NewUser,
  type UserRecord,
  type UsersRepository,
} from '../../domain/ports.js';
import { type AuthDatabase } from './auth-database.js';
import { users } from './schema.js';

@Injectable()
export class DrizzleUsersRepository implements UsersRepository {
  constructor(private readonly transactions: TransactionContext) {}

  /** La transacción de la unidad de trabajo en curso, o la base si no hay. */
  private get db(): AuthDatabase {
    return this.transactions.db as unknown as AuthDatabase;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    return (
      (await this.db.query.users.findFirst({
        where: eq(users.email, email),
      })) ?? null
    );
  }

  async findById(id: string): Promise<UserRecord | null> {
    return (
      (await this.db.query.users.findFirst({ where: eq(users.id, id) })) ?? null
    );
  }

  async create(user: NewUser): Promise<UserRecord> {
    try {
      const [row] = await this.db.insert(users).values(user).returning();
      return row;
    } catch (error: unknown) {
      if (isUniqueViolation(error)) throw new EmailTakenError();
      throw error;
    }
  }

  async setLoginFailures(
    id: string,
    attempts: number,
    lockedUntil: Date | null,
  ): Promise<void> {
    await this.db
      .update(users)
      .set({ failedLoginAttempts: attempts, lockedUntil })
      .where(eq(users.id, id));
  }

  async updateRole(id: string, role: Role): Promise<void> {
    await this.db.update(users).set({ role }).where(eq(users.id, id));
  }

  async markEmailVerified(id: string, at: Date): Promise<void> {
    await this.db
      .update(users)
      .set({ emailVerifiedAt: at })
      .where(and(eq(users.id, id), isNull(users.emailVerifiedAt)));
  }

  async updatePassword(id: string, passwordHash: string): Promise<void> {
    await this.db
      .update(users)
      .set({ passwordHash, failedLoginAttempts: 0, lockedUntil: null })
      .where(eq(users.id, id));
  }

  async countByRole(role: Role): Promise<number> {
    const [row] = await this.db
      .select({ value: count() })
      .from(users)
      .where(eq(users.role, role));
    return row?.value ?? 0;
  }
}
