const UNIQUE_VIOLATION = '23505';

/** ¿El error es una violación de índice único? Drizzle a veces lo envuelve en `cause`. */
export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  if (code === UNIQUE_VIOLATION) {
    return true;
  }
  return (
    typeof cause === 'object' &&
    cause !== null &&
    (cause as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}
