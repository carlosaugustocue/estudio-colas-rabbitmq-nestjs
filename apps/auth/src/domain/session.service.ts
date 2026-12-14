import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AuthSession, PublicUser, TokenPair } from '@bookstore/contracts';
import {
  AUTH_PORTS,
  type Clock,
  type RefreshTokenRepository,
  type TokenIssuer,
  type UserRecord,
} from './ports.js';
import { SECURITY_POLICY } from './security-policy.js';

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    emailVerified: user.emailVerifiedAt !== null,
    createdAt: user.createdAt.toISOString(),
  };
}

/** Emite access y refresh tokens. Lo usan el login, el registro y el cambio de contraseña. */
@Injectable()
export class SessionService {
  constructor(
    @Inject(AUTH_PORTS.REFRESH_TOKENS)
    private readonly refreshTokens: RefreshTokenRepository,
    @Inject(AUTH_PORTS.TOKENS) private readonly tokens: TokenIssuer,
    @Inject(AUTH_PORTS.CLOCK) private readonly clock: Clock,
  ) {}

  /** Sesión nueva (familia de refresh tokens nueva). */
  async start(user: UserRecord): Promise<AuthSession> {
    return {
      user: toPublicUser(user),
      ...(await this.issueTokens(user, randomUUID())),
    };
  }

  async issueTokens(user: UserRecord, familyId: string): Promise<TokenPair> {
    const access = await this.tokens.signAccessToken({
      sub: user.id,
      email: user.email,
      role: user.role,
      emailVerified: user.emailVerifiedAt !== null,
    });
    const refresh = this.tokens.newRefreshToken();
    await this.refreshTokens.create({
      userId: user.id,
      tokenHash: refresh.hash,
      familyId,
      expiresAt: new Date(
        this.clock.now().getTime() + SECURITY_POLICY.REFRESH_TOKEN_TTL_MS,
      ),
    });
    return {
      accessToken: access.token,
      expiresIn: access.expiresIn,
      refreshToken: refresh.token,
    };
  }
}
