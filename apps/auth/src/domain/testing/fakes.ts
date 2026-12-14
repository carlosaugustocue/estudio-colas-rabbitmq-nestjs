import { randomUUID } from 'node:crypto';
import type {
  AccessTokenClaims,
  AccountLink,
  Role,
} from '@bookstore/contracts';
import {
  EmailTakenError,
  type AccountTokenPurpose,
  type AccountTokensRepository,
  type AuthEventsPublisher,
  type Clock,
  type NewUser,
  type PasswordHasher,
  type RefreshTokenRecord,
  type RefreshTokenRepository,
  type TokenIssuer,
  type UserRecord,
  type UsersRepository,
} from '../ports.js';

/** Implementaciones en memoria de los puertos, solo para tests. */
export class InMemoryUsers implements UsersRepository {
  readonly rows = new Map<string, UserRecord>();

  async findByEmail(email: string): Promise<UserRecord | null> {
    return [...this.rows.values()].find((u) => u.email === email) ?? null;
  }
  async findById(id: string): Promise<UserRecord | null> {
    return this.rows.get(id) ?? null;
  }
  async create(user: NewUser): Promise<UserRecord> {
    if (await this.findByEmail(user.email)) throw new EmailTakenError();
    const row: UserRecord = {
      ...user,
      id: randomUUID(),
      failedLoginAttempts: 0,
      lockedUntil: null,
      emailVerifiedAt: user.emailVerifiedAt ?? null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    };
    this.rows.set(row.id, row);
    return row;
  }
  async setLoginFailures(
    id: string,
    attempts: number,
    lockedUntil: Date | null,
  ): Promise<void> {
    const row = this.rows.get(id);
    if (row)
      this.rows.set(id, { ...row, failedLoginAttempts: attempts, lockedUntil });
  }
  async updateRole(id: string, role: Role): Promise<void> {
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { ...row, role });
  }
  async markEmailVerified(id: string, at: Date): Promise<void> {
    const row = this.rows.get(id);
    if (row && !row.emailVerifiedAt)
      this.rows.set(id, { ...row, emailVerifiedAt: at });
  }
  async updatePassword(id: string, passwordHash: string): Promise<void> {
    const row = this.rows.get(id);
    if (row)
      this.rows.set(id, {
        ...row,
        passwordHash,
        failedLoginAttempts: 0,
        lockedUntil: null,
      });
  }
  async countByRole(role: Role): Promise<number> {
    return [...this.rows.values()].filter((u) => u.role === role).length;
  }
}

export class InMemoryRefreshTokens implements RefreshTokenRepository {
  readonly rows = new Map<string, RefreshTokenRecord & { tokenHash: string }>();

  async create(t: {
    userId: string;
    tokenHash: string;
    familyId: string;
    expiresAt: Date;
  }): Promise<void> {
    const id = randomUUID();
    this.rows.set(id, { ...t, id, revokedAt: null });
  }
  async findByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    return (
      [...this.rows.values()].find((t) => t.tokenHash === tokenHash) ?? null
    );
  }
  async revokeIfActive(id: string, at: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.revokedAt) return false;
    this.rows.set(id, { ...row, revokedAt: at });
    return true;
  }
  async revokeFamily(familyId: string, at: Date): Promise<void> {
    for (const [id, row] of this.rows) {
      if (row.familyId === familyId && !row.revokedAt)
        this.rows.set(id, { ...row, revokedAt: at });
    }
  }
  async revokeAllForUser(userId: string, at: Date): Promise<void> {
    for (const [id, row] of this.rows) {
      if (row.userId === userId && !row.revokedAt)
        this.rows.set(id, { ...row, revokedAt: at });
    }
  }
}

interface AccountTokenRow {
  userId: string;
  purpose: AccountTokenPurpose;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

export class InMemoryAccountTokens implements AccountTokensRepository {
  readonly rows: AccountTokenRow[] = [];

  async issue(t: {
    userId: string;
    purpose: AccountTokenPurpose;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<void> {
    for (const [i, row] of this.rows.entries()) {
      if (row.userId === t.userId && row.purpose === t.purpose && !row.usedAt)
        this.rows[i] = { ...row, usedAt: t.now };
    }
    this.rows.push({
      userId: t.userId,
      purpose: t.purpose,
      tokenHash: t.tokenHash,
      expiresAt: t.expiresAt,
      usedAt: null,
      createdAt: t.now,
    });
  }
  async consume(
    tokenHash: string,
    purpose: AccountTokenPurpose,
    now: Date,
  ): Promise<string | null> {
    const i = this.rows.findIndex(
      (r) =>
        r.tokenHash === tokenHash &&
        r.purpose === purpose &&
        !r.usedAt &&
        r.expiresAt > now,
    );
    if (i < 0) return null;
    this.rows[i] = { ...this.rows[i], usedAt: now };
    return this.rows[i].userId;
  }
  async countIssuedSince(
    userId: string,
    purpose: AccountTokenPurpose,
    since: Date,
  ): Promise<number> {
    return this.rows.filter(
      (r) =>
        r.userId === userId && r.purpose === purpose && r.createdAt >= since,
    ).length;
  }
}

/** "Hash" reversible y obvio: suficiente para probar la lógica, nunca para producción. */
export class FakeHasher implements PasswordHasher {
  readonly verifyCalls: string[] = [];
  async hash(password: string): Promise<string> {
    return `hashed:${password}`;
  }
  async verify(hash: string, password: string): Promise<boolean> {
    this.verifyCalls.push(hash);
    return hash === `hashed:${password}`;
  }
}

export class FakeTokens implements TokenIssuer {
  private counter = 0;
  async signAccessToken(
    claims: AccessTokenClaims,
  ): Promise<{ token: string; expiresIn: number }> {
    const verified = claims.emailVerified ? 'verified' : 'unverified';
    return {
      token: `access:${claims.sub}:${claims.role}:${verified}`,
      expiresIn: 900,
    };
  }
  newRefreshToken(): { token: string; hash: string } {
    this.counter += 1;
    const token = `refresh-${this.counter}-${'x'.repeat(40)}`;
    return { token, hash: this.hashRefreshToken(token) };
  }
  hashRefreshToken(token: string): string {
    return `h(${token})`;
  }
}

export class RecordingEvents implements AuthEventsPublisher {
  readonly registered: string[] = [];
  readonly roleChanges: { userId: string; newRole: Role }[] = [];
  /** Enlaces anunciados (en claro, como los recibiría el correo). */
  readonly links: {
    purpose: AccountTokenPurpose;
    userId: string;
    link: AccountLink;
  }[] = [];
  readonly passwordChanges: { userId: string; via: 'RESET' | 'CHANGE' }[] =
    [];
  async userRegistered(user: UserRecord, link: AccountLink): Promise<void> {
    this.registered.push(user.id);
    this.links.push({ purpose: 'VERIFY_EMAIL', userId: user.id, link });
  }
  async accountLinkRequested(
    purpose: AccountTokenPurpose,
    user: UserRecord,
    link: AccountLink,
  ): Promise<void> {
    this.links.push({ purpose, userId: user.id, link });
  }
  async passwordChanged(
    user: UserRecord,
    via: 'RESET' | 'CHANGE',
  ): Promise<void> {
    this.passwordChanges.push({ userId: user.id, via });
  }
  async roleChanged(change: { userId: string; newRole: Role }): Promise<void> {
    this.roleChanges.push({ userId: change.userId, newRole: change.newRole });
  }
}

export class FakeClock implements Clock {
  constructor(private current = new Date('2026-06-01T12:00:00Z')) {}
  now(): Date {
    return this.current;
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}
