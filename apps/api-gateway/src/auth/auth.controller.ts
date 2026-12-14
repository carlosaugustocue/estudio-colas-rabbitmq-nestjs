import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  AUTH_RPC,
  passwordSchema,
  requestPasswordResetSchema,
  resetPasswordRequestSchema,
  verifyEmailRequestSchema,
  loginRequestSchema,
  refreshRequestSchema,
  registerRequestSchema,
  type AccessTokenClaims,
  type AuthSession,
  type LoginRequest,
  type PublicUser,
  type RefreshRequest,
  type RegisterRequest,
  type RequestPasswordReset,
  type ResetPasswordRequest,
  type TokenPair,
  type VerifyEmailRequest,
} from '@bookstore/contracts';
import { RpcClient } from '../rpc/rpc-client.js';
import { CorrelationId, CurrentUser, Public } from './decorators.js';

/** Límite estricto contra fuerza bruta: 5 intentos por minuto por IP. */
const STRICT_LIMIT = { default: { limit: 5, ttl: 60_000 } };

const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});

@Controller('auth')
export class AuthController {
  constructor(private readonly rpc: RpcClient) {}

  @Public()
  @Throttle(STRICT_LIMIT)
  @Post('register')
  register(
    @Body({ schema: registerRequestSchema }) body: RegisterRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<AuthSession> {
    return this.rpc.call(AUTH_RPC.REGISTER, body, correlationId);
  }

  @Public()
  @Throttle(STRICT_LIMIT)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(
    @Body({ schema: loginRequestSchema }) body: LoginRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<AuthSession> {
    return this.rpc.call(AUTH_RPC.LOGIN, body, correlationId);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(
    @Body({ schema: refreshRequestSchema }) body: RefreshRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<TokenPair> {
    return this.rpc.call(AUTH_RPC.REFRESH, body, correlationId);
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Body({ schema: refreshRequestSchema }) body: RefreshRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<void> {
    await this.rpc.call(AUTH_RPC.LOGOUT, body, correlationId);
  }

  @Get('me')
  me(
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<PublicUser> {
    return this.rpc.call(
      AUTH_RPC.GET_USER,
      { userId: user.sub },
      correlationId,
    );
  }

  /** El código llega en el enlace del correo de bienvenida (o de "reenviar"). */
  @Public()
  @Throttle(STRICT_LIMIT)
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  verifyEmail(
    @Body({ schema: verifyEmailRequestSchema }) body: VerifyEmailRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<PublicUser> {
    return this.rpc.call(AUTH_RPC.VERIFY_EMAIL, body, correlationId);
  }

  @Throttle(STRICT_LIMIT)
  @Post('verify-email/resend')
  @HttpCode(HttpStatus.ACCEPTED)
  resendVerification(
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<{ sent: true }> {
    return this.rpc.call(
      AUTH_RPC.RESEND_VERIFICATION,
      { actorId: user.sub },
      correlationId,
    );
  }

  /** Siempre 202, exista o no la cuenta: no revela qué emails están registrados. */
  @Public()
  @Throttle(STRICT_LIMIT)
  @Post('password-reset')
  @HttpCode(HttpStatus.ACCEPTED)
  requestPasswordReset(
    @Body({ schema: requestPasswordResetSchema }) body: RequestPasswordReset,
    @CorrelationId() correlationId?: string,
  ): Promise<{ accepted: true }> {
    return this.rpc.call(AUTH_RPC.REQUEST_PASSWORD_RESET, body, correlationId);
  }

  /** Cambia la contraseña con el código del correo y cierra todas las sesiones. */
  @Public()
  @Throttle(STRICT_LIMIT)
  @Post('password-reset/confirm')
  @HttpCode(HttpStatus.OK)
  resetPassword(
    @Body({ schema: resetPasswordRequestSchema }) body: ResetPasswordRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<{ reset: true }> {
    return this.rpc.call(AUTH_RPC.RESET_PASSWORD, body, correlationId);
  }

  /** Con la sesión iniciada: pide la actual, cierra las demás sesiones y devuelve una nueva. */
  @Throttle(STRICT_LIMIT)
  @Post('password')
  @HttpCode(HttpStatus.OK)
  changePassword(
    @CurrentUser() user: AccessTokenClaims,
    @Body({ schema: changePasswordBodySchema })
    body: z.infer<typeof changePasswordBodySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<AuthSession> {
    return this.rpc.call(
      AUTH_RPC.CHANGE_PASSWORD,
      { actorId: user.sub, ...body },
      correlationId,
    );
  }
}
