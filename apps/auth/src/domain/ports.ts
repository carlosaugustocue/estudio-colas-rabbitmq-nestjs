import type {
  AccessTokenClaims,
  AccountLink,
  Role,
} from '@bookstore/contracts';

export interface UserRecord {
  id: string;
  email: string;
  fullName: string;
  passwordHash: string;
  role: Role;
  failedLoginAttempts: number;
  lockedUntil: Date | null;
  emailVerifiedAt: Date | null;
  createdAt: Date;
}

export interface NewUser {
  email: string;
  fullName: string;
  passwordHash: string;
  role: Role;
  /** El admin inicial nace verificado; los clientes, no. */
  emailVerifiedAt?: Date | null;
}

export class EmailTakenError extends Error {
  constructor() {
    super('El email ya está registrado');
    this.name = 'EmailTakenError';
  }
}

export interface UsersRepository {
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  /** Lanza EmailTakenError si el email ya existe (también ante carreras: índice único). */
  create(user: NewUser): Promise<UserRecord>;
  setLoginFailures(
    id: string,
    attempts: number,
    lockedUntil: Date | null,
  ): Promise<void>;
  updateRole(id: string, role: Role): Promise<void>;
  /** Solo si aún no lo estaba. */
  markEmailVerified(id: string, at: Date): Promise<void>;
  /** Cambia el hash y quita el bloqueo por intentos fallidos. */
  updatePassword(id: string, passwordHash: string): Promise<void>;
  countByRole(role: Role): Promise<number>;
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  familyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface RefreshTokenRepository {
  create(token: {
    userId: string;
    tokenHash: string;
    familyId: string;
    expiresAt: Date;
  }): Promise<void>;
  findByHash(tokenHash: string): Promise<RefreshTokenRecord | null>;
  /** Revoca solo si sigue activo. Devuelve false si otro proceso ya lo usó: es una reutilización. */
  revokeIfActive(id: string, at: Date): Promise<boolean>;
  revokeFamily(familyId: string, at: Date): Promise<void>;
  /** Cierra todas las sesiones del usuario (al cambiar o restablecer la contraseña). */
  revokeAllForUser(userId: string, at: Date): Promise<void>;
}

export type AccountTokenPurpose = 'VERIFY_EMAIL' | 'RESET_PASSWORD';

export interface AccountTokensRepository {
  /** Guarda el nuevo código e invalida los anteriores sin usar del mismo propósito. */
  issue(token: {
    userId: string;
    purpose: AccountTokenPurpose;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<void>;
  /**
   * Lo marca usado y devuelve su usuario, solo si existe, es de ese propósito,
   * no venció y nadie lo usó antes (UPDATE condicional: dos usos a la vez, uno gana).
   */
  consume(
    tokenHash: string,
    purpose: AccountTokenPurpose,
    now: Date,
  ): Promise<string | null>;
  /** Cuántos se emitieron desde `since` (límite de correos por usuario). */
  countIssuedSince(
    userId: string,
    purpose: AccountTokenPurpose,
    since: Date,
  ): Promise<number>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

export interface TokenIssuer {
  signAccessToken(
    claims: AccessTokenClaims,
  ): Promise<{ token: string; expiresIn: number }>;
  /** Token opaco aleatorio y su hash (solo el hash se guarda en la BD). */
  newRefreshToken(): { token: string; hash: string };
  hashRefreshToken(token: string): string;
}

export interface AuthEventsPublisher {
  userRegistered(
    user: UserRecord,
    verification: AccountLink,
    correlationId?: string,
  ): Promise<void>;
  accountLinkRequested(
    purpose: AccountTokenPurpose,
    user: UserRecord,
    link: AccountLink,
    correlationId?: string,
  ): Promise<void>;
  passwordChanged(
    user: UserRecord,
    via: 'RESET' | 'CHANGE',
    correlationId?: string,
  ): Promise<void>;
  roleChanged(
    change: {
      userId: string;
      previousRole: Role;
      newRole: Role;
      changedBy: string;
    },
    correlationId?: string,
  ): Promise<void>;
}

export interface Clock {
  now(): Date;
}

export const AUTH_PORTS = {
  USERS: Symbol('UsersRepository'),
  REFRESH_TOKENS: Symbol('RefreshTokenRepository'),
  ACCOUNT_TOKENS: Symbol('AccountTokensRepository'),
  HASHER: Symbol('PasswordHasher'),
  TOKENS: Symbol('TokenIssuer'),
  EVENTS: Symbol('AuthEventsPublisher'),
  CLOCK: Symbol('Clock'),
} as const;
