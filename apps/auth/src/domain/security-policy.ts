/** Reglas de seguridad de la autenticación, en un solo lugar. */
export const SECURITY_POLICY = {
  /** Intentos fallidos seguidos antes de bloquear la cuenta. */
  MAX_FAILED_LOGINS: 5,
  /** Duración del bloqueo. */
  LOCK_DURATION_MS: 15 * 60 * 1000,
  /** Vida del refresh token. */
  REFRESH_TOKEN_TTL_MS: 7 * 24 * 60 * 60 * 1000,
  /** Vida del enlace para confirmar el email. */
  VERIFY_EMAIL_TTL_MS: 24 * 60 * 60 * 1000,
  /** Vida del enlace para restablecer la contraseña: corto, porque da acceso a la cuenta. */
  RESET_PASSWORD_TTL_MS: 30 * 60 * 1000,
  /** Correos de cuenta (de cada tipo) por usuario y hora: nadie puede inundar un buzón ajeno. */
  MAX_ACCOUNT_EMAILS_PER_HOUR: 3,
} as const;
