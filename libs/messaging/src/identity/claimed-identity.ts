import { ROLES, type AccessTokenClaims, type Role } from '@bookstore/contracts';

/**
 * La identidad que una petición RPC dice traer: `actor: { id, role }` (casi
 * todas) o `actorId` (cambio de rol en auth, que además consulta su base).
 */
export interface ClaimedIdentity {
  id: string;
  role?: Role;
  /** Si la petición dice que el email está verificado, el token debe decirlo también. */
  emailVerified?: boolean;
}

const isRole = (value: unknown): value is Role =>
  typeof value === 'string' && (ROLES as readonly string[]).includes(value);

/**
 * Lee la identidad declarada sin validar el resto de la petición (eso lo hace
 * cada handler). Si `actor` o `actorId` existen pero están mal formados, se
 * devuelve una identidad imposible de cumplir: así nunca se cuela una petición
 * por tener el campo roto.
 */
export function claimedIdentity(payload: unknown): ClaimedIdentity | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  if ('actor' in record) {
    const actor = record.actor as Record<string, unknown> | null | undefined;
    const id = actor?.id;
    const role = actor?.role;
    if (typeof id !== 'string' || !isRole(role)) {
      return { id: '' };
    }
    return actor?.emailVerified === true
      ? { id, role, emailVerified: true }
      : { id, role };
  }
  if ('actorId' in record) {
    return typeof record.actorId === 'string'
      ? { id: record.actorId }
      : { id: '' };
  }
  return null;
}

export type IdentityDecision =
  | { allowed: true }
  | { allowed: false; reason: 'missing-token' | 'invalid-token' | 'mismatch' };

/**
 * ¿El token verificado respalda la identidad declarada? El usuario debe ser
 * el mismo y, si la petición dice un rol, también el rol: un CUSTOMER con su
 * token válido no puede pedir algo "como ADMIN".
 */
export function decideIdentity(
  claimed: ClaimedIdentity,
  token: { present: boolean; claims: AccessTokenClaims | null },
): IdentityDecision {
  if (!token.present) {
    return { allowed: false, reason: 'missing-token' };
  }
  if (!token.claims) {
    return { allowed: false, reason: 'invalid-token' };
  }
  const sameUser = claimed.id !== '' && token.claims.sub === claimed.id;
  const sameRole =
    claimed.role === undefined || token.claims.role === claimed.role;
  const verifiedBacked =
    claimed.emailVerified !== true || token.claims.emailVerified;
  return sameUser && sameRole && verifiedBacked
    ? { allowed: true }
    : { allowed: false, reason: 'mismatch' };
}
