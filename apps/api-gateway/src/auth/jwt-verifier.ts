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
});

export const JWT_VERIFIER = Symbol('JwtVerifier');

/**
 * Verifica access tokens con la llave PÚBLICA: el gateway puede comprobar
 * tokens pero nunca emitirlos. Solo acepta RS256 (bloquea alg=none y HS256).
 */
export class JwtVerifier {
  private readonly key: Promise<CryptoKey>;

  constructor(publicKeyPem: string) {
    this.key = importSPKI(publicKeyPem, 'RS256');
  }

  /** Devuelve los claims o null si el token no es válido por cualquier motivo. */
  async verify(token: string): Promise<AccessTokenClaims | null> {
    try {
      const { payload } = await jwtVerify(token, await this.key, {
        algorithms: ['RS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      const parsed = claimsSchema.safeParse(payload);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
}
