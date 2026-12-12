import { Inject, Injectable } from '@nestjs/common';
import { count, eq } from 'drizzle-orm';
import type { Role } from '@bookstore/contracts';
import {
  EmailTakenError,
  type NewUser,
  type UserRecord,
  type UsersRepository,
} from '../../domain/ports.js';
import { AUTH_DB, type AuthDatabase } from './database.module.js';
import { users } from './schema.js';

const UNIQUE_VIOLATION = '23505';

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  ((error as { code?: unknown }).code === UNIQUE_VIOLATION ||
    (error as { cause?: { code?: unknown } }).cause?.code === UNIQUE_VIOLATION);

@Injectable()
export class DrizzleUsersRepository implements UsersRepository {
  constructor(@Inject(AUTH_DB) private readonly db: AuthDatabase) {}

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

  async countByRole(role: Role): Promise<number> {
    const [row] = await this.db
      .select({ value: count() })
      .from(users)
      .where(eq(users.role, role));
    return row?.value ?? 0;
  }
}
