import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  rpcFail,
  rpcOk,
  type AuthSession,
  type ChangeRoleRequest,
  type GetUserRequest,
  type LoginRequest,
  type PublicUser,
  type RefreshRequest,
  type RegisterRequest,
  type RpcResult,
  type TokenPair,
} from '@bookstore/contracts';
import { UNIT_OF_WORK, type UnitOfWork } from '@bookstore/common';
import {
  AUTH_PORTS,
  EmailTakenError,
  type AuthEventsPublisher,
  type Clock,
  type PasswordHasher,
  type RefreshTokenRepository,
  type TokenIssuer,
  type UserRecord,
  type UsersRepository,
} from './ports.js';
import { SECURITY_POLICY } from './security-policy.js';

const INVALID_CREDENTIALS = 'Email o contraseña incorrectos';
const INVALID_REFRESH = 'Sesión inválida o vencida';

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
  };
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  /** Hash real de un texto aleatorio: se verifica contra él cuando el email no existe. */
  private dummyHash: Promise<string> | undefined;

  constructor(
    @Inject(AUTH_PORTS.USERS) private readonly users: UsersRepository,
    @Inject(AUTH_PORTS.REFRESH_TOKENS)
    private readonly refreshTokens: RefreshTokenRepository,
    @Inject(AUTH_PORTS.HASHER) private readonly hasher: PasswordHasher,
    @Inject(AUTH_PORTS.TOKENS) private readonly tokens: TokenIssuer,
    @Inject(AUTH_PORTS.EVENTS) private readonly events: AuthEventsPublisher,
    @Inject(AUTH_PORTS.CLOCK) private readonly clock: Clock,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  async register(
    req: RegisterRequest,
    correlationId?: string,
  ): Promise<RpcResult<AuthSession>> {
    try {
      // Hash fuera de la transacción: es lento (argon2) y no toca la base.
      const passwordHash = await this.hasher.hash(req.password);
      const user = await this.unitOfWork.run(async () => {
        const created = await this.users.create({
          email: req.email,
          fullName: req.fullName,
          passwordHash,
          role: 'CUSTOMER',
        });
        await this.events.userRegistered(created, correlationId);
        return created;
      });
      return rpcOk(await this.startSession(user));
    } catch (error: unknown) {
      if (error instanceof EmailTakenError) {
        return rpcFail('EMAIL_TAKEN', 'Ya existe una cuenta con ese email');
      }
      throw error;
    }
  }

  async login(req: LoginRequest): Promise<RpcResult<AuthSession>> {
    const user = await this.users.findByEmail(req.email);
    if (!user) {
      await this.hasher.verify(await this.getDummyHash(), req.password);
      return rpcFail('INVALID_CREDENTIALS', INVALID_CREDENTIALS);
    }

    const now = this.clock.now();
    if (user.lockedUntil && user.lockedUntil > now) {
      return rpcFail(
        'ACCOUNT_LOCKED',
        'Cuenta bloqueada temporalmente por intentos fallidos',
      );
    }

    if (!(await this.hasher.verify(user.passwordHash, req.password))) {
      return this.registerFailedLogin(user, now);
    }

    if (user.failedLoginAttempts > 0 || user.lockedUntil) {
      await this.users.setLoginFailures(user.id, 0, null);
    }
    return rpcOk(await this.startSession(user));
  }

  async refresh(req: RefreshRequest): Promise<RpcResult<TokenPair>> {
    const now = this.clock.now();
    const record = await this.refreshTokens.findByHash(
      this.tokens.hashRefreshToken(req.refreshToken),
    );
    if (!record || record.expiresAt <= now) {
      return rpcFail('INVALID_REFRESH_TOKEN', INVALID_REFRESH);
    }

    if (!(await this.refreshTokens.revokeIfActive(record.id, now))) {
      // Ya se había usado: alguien tiene una copia. Se corta toda la sesión.
      this.logger.warn({
        msg: 'Reutilización de refresh token: se revoca la familia',
        userId: record.userId,
      });
      await this.refreshTokens.revokeFamily(record.familyId, now);
      return rpcFail('INVALID_REFRESH_TOKEN', INVALID_REFRESH);
    }

    const user = await this.users.findById(record.userId);
    if (!user) {
      return rpcFail('INVALID_REFRESH_TOKEN', INVALID_REFRESH);
    }
    return rpcOk(await this.issueTokens(user, record.familyId));
  }

  async logout(req: RefreshRequest): Promise<RpcResult<{ loggedOut: true }>> {
    const record = await this.refreshTokens.findByHash(
      this.tokens.hashRefreshToken(req.refreshToken),
    );
    if (record) {
      await this.refreshTokens.revokeFamily(record.familyId, this.clock.now());
    }
    return rpcOk({ loggedOut: true });
  }

  async getUser(req: GetUserRequest): Promise<RpcResult<PublicUser>> {
    const user = await this.users.findById(req.userId);
    return user
      ? rpcOk(toPublicUser(user))
      : rpcFail('NOT_FOUND', 'Usuario no encontrado');
  }

  async changeRole(
    req: ChangeRoleRequest,
    correlationId?: string,
  ): Promise<RpcResult<PublicUser>> {
    const actor = await this.users.findById(req.actorId);
    if (actor?.role !== 'ADMIN') {
      return rpcFail('FORBIDDEN', 'Solo un administrador puede cambiar roles');
    }
    if (req.actorId === req.userId) {
      return rpcFail('FORBIDDEN', 'No puedes cambiar tu propio rol');
    }

    const target = await this.users.findById(req.userId);
    if (!target) {
      return rpcFail('NOT_FOUND', 'Usuario no encontrado');
    }

    await this.unitOfWork.run(async () => {
      await this.users.updateRole(target.id, req.role);
      await this.events.roleChanged(
        {
          userId: target.id,
          previousRole: target.role,
          newRole: req.role,
          changedBy: actor.id,
        },
        correlationId,
      );
    });
    return rpcOk(toPublicUser({ ...target, role: req.role }));
  }

  private async registerFailedLogin(
    user: UserRecord,
    now: Date,
  ): Promise<RpcResult<AuthSession>> {
    const attempts = user.failedLoginAttempts + 1;
    const shouldLock = attempts >= SECURITY_POLICY.MAX_FAILED_LOGINS;
    await this.users.setLoginFailures(
      user.id,
      shouldLock ? 0 : attempts,
      shouldLock
        ? new Date(now.getTime() + SECURITY_POLICY.LOCK_DURATION_MS)
        : null,
    );
    if (shouldLock) {
      this.logger.warn({
        msg: 'Cuenta bloqueada por intentos fallidos',
        userId: user.id,
      });
    }
    return rpcFail('INVALID_CREDENTIALS', INVALID_CREDENTIALS);
  }

  private async startSession(user: UserRecord): Promise<AuthSession> {
    return {
      user: toPublicUser(user),
      ...(await this.issueTokens(user, randomUUID())),
    };
  }

  private async issueTokens(
    user: UserRecord,
    familyId: string,
  ): Promise<TokenPair> {
    const access = await this.tokens.signAccessToken({
      sub: user.id,
      email: user.email,
      role: user.role,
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

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= this.hasher.hash(randomUUID());
    return this.dummyHash;
  }
}
