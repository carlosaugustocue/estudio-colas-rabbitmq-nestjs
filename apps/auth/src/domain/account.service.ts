import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  rpcFail,
  rpcOk,
  type AccountLink,
  type AuthSession,
  type ChangePasswordRequest,
  type PublicUser,
  type RequestPasswordReset,
  type ResendVerificationRequest,
  type ResetPasswordRequest,
  type RpcResult,
  type VerifyEmailRequest,
} from '@bookstore/contracts';
import { UNIT_OF_WORK, type UnitOfWork } from '@bookstore/common';
import {
  AUTH_PORTS,
  type AccountTokenPurpose,
  type AccountTokensRepository,
  type AuthEventsPublisher,
  type Clock,
  type PasswordHasher,
  type RefreshTokenRepository,
  type TokenIssuer,
  type UserRecord,
  type UsersRepository,
} from './ports.js';
import { SECURITY_POLICY } from './security-policy.js';
import { SessionService, toPublicUser } from './session.service.js';

const INVALID_LINK = 'El enlace no es válido, ya se usó o venció';
const HOUR_MS = 60 * 60 * 1000;

const TTL: Record<AccountTokenPurpose, number> = {
  VERIFY_EMAIL: SECURITY_POLICY.VERIFY_EMAIL_TTL_MS,
  RESET_PASSWORD: SECURITY_POLICY.RESET_PASSWORD_TTL_MS,
};

/**
 * Cuenta: confirmar el email, restablecer y cambiar la contraseña. Los
 * enlaces son códigos aleatorios de un solo uso; auth guarda solo su hash y
 * los anuncia por evento (Outbox) para que notifications envíe el correo.
 */
@Injectable()
export class AccountService {
  private readonly logger = new Logger(AccountService.name);

  constructor(
    @Inject(AUTH_PORTS.USERS) private readonly users: UsersRepository,
    @Inject(AUTH_PORTS.ACCOUNT_TOKENS)
    private readonly accountTokens: AccountTokensRepository,
    @Inject(AUTH_PORTS.REFRESH_TOKENS)
    private readonly refreshTokens: RefreshTokenRepository,
    @Inject(AUTH_PORTS.HASHER) private readonly hasher: PasswordHasher,
    @Inject(AUTH_PORTS.TOKENS) private readonly tokens: TokenIssuer,
    @Inject(AUTH_PORTS.EVENTS) private readonly events: AuthEventsPublisher,
    @Inject(AUTH_PORTS.CLOCK) private readonly clock: Clock,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    private readonly sessions: SessionService,
  ) {}

  /**
   * Código nuevo (invalida los anteriores del mismo tipo). Devuelve el enlace
   * en claro, que solo viaja en el evento hacia el correo. Va dentro de la
   * unidad de trabajo de quien lo pide.
   */
  async newLink(
    user: UserRecord,
    purpose: AccountTokenPurpose,
  ): Promise<AccountLink> {
    const now = this.clock.now();
    const { token, hash } = this.tokens.newRefreshToken();
    const expiresAt = new Date(now.getTime() + TTL[purpose]);
    await this.accountTokens.issue({
      userId: user.id,
      purpose,
      tokenHash: hash,
      expiresAt,
      now,
    });
    return { token, expiresAt: expiresAt.toISOString() };
  }

  async verifyEmail(req: VerifyEmailRequest): Promise<RpcResult<PublicUser>> {
    const now = this.clock.now();
    const user = await this.unitOfWork.run(async () => {
      const userId = await this.accountTokens.consume(
        this.tokens.hashRefreshToken(req.token),
        'VERIFY_EMAIL',
        now,
      );
      if (!userId) return null;
      await this.users.markEmailVerified(userId, now);
      return this.users.findById(userId);
    });
    return user
      ? rpcOk(toPublicUser(user))
      : rpcFail('INVALID_LINK', INVALID_LINK);
  }

  async resendVerification(
    req: ResendVerificationRequest,
    correlationId?: string,
  ): Promise<RpcResult<{ sent: true }>> {
    const user = await this.users.findById(req.actorId);
    if (!user) return rpcFail('NOT_FOUND', 'Usuario no encontrado');
    if (user.emailVerifiedAt) {
      return rpcFail('CONFLICT', 'Tu email ya está confirmado');
    }
    if (!(await this.underHourlyLimit(user.id, 'VERIFY_EMAIL'))) {
      return rpcFail(
        'TOO_MANY_REQUESTS',
        'Ya te enviamos varios correos: revisa tu buzón o vuelve a intentarlo en una hora',
      );
    }
    await this.unitOfWork.run(async () => {
      const link = await this.newLink(user, 'VERIFY_EMAIL');
      await this.events.accountLinkRequested(
        'VERIFY_EMAIL',
        user,
        link,
        correlationId,
      );
    });
    return rpcOk({ sent: true });
  }

  /**
   * Siempre responde lo mismo, exista o no la cuenta y aunque se pase del
   * límite: la respuesta no revela qué emails están registrados.
   */
  async requestPasswordReset(
    req: RequestPasswordReset,
    correlationId?: string,
  ): Promise<RpcResult<{ accepted: true }>> {
    const accepted = rpcOk({ accepted: true } as const);
    const user = await this.users.findByEmail(req.email);
    if (!user) return accepted;
    if (!(await this.underHourlyLimit(user.id, 'RESET_PASSWORD'))) {
      this.logger.warn({
        msg: 'Límite de correos de restablecimiento alcanzado',
        userId: user.id,
      });
      return accepted;
    }
    await this.unitOfWork.run(async () => {
      const link = await this.newLink(user, 'RESET_PASSWORD');
      await this.events.accountLinkRequested(
        'RESET_PASSWORD',
        user,
        link,
        correlationId,
      );
    });
    return accepted;
  }

  async resetPassword(
    req: ResetPasswordRequest,
    correlationId?: string,
  ): Promise<RpcResult<{ reset: true }>> {
    // argon2 es lento: fuera de la transacción.
    const passwordHash = await this.hasher.hash(req.newPassword);
    const now = this.clock.now();
    const user = await this.unitOfWork.run(async () => {
      const userId = await this.accountTokens.consume(
        this.tokens.hashRefreshToken(req.token),
        'RESET_PASSWORD',
        now,
      );
      if (!userId) return null;
      await this.users.updatePassword(userId, passwordHash);
      // Abrió el enlace que llegó a su buzón: el email es suyo.
      await this.users.markEmailVerified(userId, now);
      // Si alguien tenía la sesión robada, la pierde.
      await this.refreshTokens.revokeAllForUser(userId, now);
      const updated = await this.users.findById(userId);
      if (updated) {
        await this.events.passwordChanged(updated, 'RESET', correlationId);
      }
      return updated;
    });
    return user
      ? rpcOk({ reset: true })
      : rpcFail('INVALID_LINK', INVALID_LINK);
  }

  /** Cierra las demás sesiones y devuelve una nueva para quien hizo el cambio. */
  async changePassword(
    req: ChangePasswordRequest,
    correlationId?: string,
  ): Promise<RpcResult<AuthSession>> {
    const user = await this.users.findById(req.actorId);
    if (!user) return rpcFail('NOT_FOUND', 'Usuario no encontrado');
    if (!(await this.hasher.verify(user.passwordHash, req.currentPassword))) {
      return rpcFail('FORBIDDEN', 'La contraseña actual no es correcta');
    }
    if (req.currentPassword === req.newPassword) {
      return rpcFail(
        'VALIDATION_FAILED',
        'La contraseña nueva debe ser distinta de la actual',
      );
    }
    const passwordHash = await this.hasher.hash(req.newPassword);
    const now = this.clock.now();
    const session = await this.unitOfWork.run(async () => {
      await this.users.updatePassword(user.id, passwordHash);
      await this.refreshTokens.revokeAllForUser(user.id, now);
      await this.events.passwordChanged(user, 'CHANGE', correlationId);
      return this.sessions.start({ ...user, passwordHash });
    });
    return rpcOk(session);
  }

  private async underHourlyLimit(
    userId: string,
    purpose: AccountTokenPurpose,
  ): Promise<boolean> {
    const since = new Date(this.clock.now().getTime() - HOUR_MS);
    const issued = await this.accountTokens.countIssuedSince(
      userId,
      purpose,
      since,
    );
    return issued < SECURITY_POLICY.MAX_ACCOUNT_EMAILS_PER_HOUR;
  }
}
