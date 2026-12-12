/** Reglas de seguridad de la autenticación, en un solo lugar. */
export const SECURITY_POLICY = {
  /** Intentos fallidos seguidos antes de bloquear la cuenta. */
  MAX_FAILED_LOGINS: 5,
  /** Duración del bloqueo. */
  LOCK_DURATION_MS: 15 * 60 * 1000,
  /** Vida del refresh token. */
  REFRESH_TOKEN_TTL_MS: 7 * 24 * 60 * 60 * 1000,
} as const;
