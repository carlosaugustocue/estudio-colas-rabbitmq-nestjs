import { importSPKI, jwtVerify, type CryptoKey } from 'jose';
import { z } from 'zod';
import {
  JWT_AUDIENCE,
  JWT_ISSUER,
  ROLES,
  type AccessTokenClaims,
} from '@bookstore/contracts';

const claimsSchema = z.object({
  sub: z.uuid(),
  email: z.email(),
  role: z.enum(ROLES),
  /** Los tokens anteriores a este campo cuentan como no verificados (duran 15 min). */
  emailVerified: z.boolean().default(false),
});

/**
 * Verifica access tokens con la llave PÚBLICA: quien la tiene (el gateway y
 * cada servicio) puede comprobar tokens pero nunca emitirlos; solo auth tiene
 * la privada. Solo acepta RS256 (bloquea alg=none y HS256).
 */
export class AccessTokenVerifier {
  private readonly key: Promise<CryptoKey>;

  constructor(publicKeyPem: string) {
    this.key = importSPKI(publicKeyPem, 'RS256');
  }

  /** Devuelve los claims o null si el token no es válido por cualquier motivo. */
  async verify(
    token: string,
    options: { clockToleranceSeconds?: number } = {},
  ): Promise<AccessTokenClaims | null> {
    return (await this.verifyWithExpiry(token, options))?.claims ?? null;
  }

  /** Igual que verify, y cuándo vence (el WebSocket de push se cierra a esa hora). */
  async verifyWithExpiry(
    token: string,
    options: { clockToleranceSeconds?: number } = {},
  ): Promise<{ claims: AccessTokenClaims; expiresAt: Date } | null> {
    try {
      const { payload } = await jwtVerify(token, await this.key, {
        algorithms: ['RS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        requiredClaims: ['exp'],
        clockTolerance: options.clockToleranceSeconds ?? 0,
      });
      const parsed = claimsSchema.safeParse(payload);
      if (!parsed.success || payload.exp === undefined) {
        return null;
      }
      return { claims: parsed.data, expiresAt: new Date(payload.exp * 1000) };
    } catch {
      return null;
    }
  }
}
