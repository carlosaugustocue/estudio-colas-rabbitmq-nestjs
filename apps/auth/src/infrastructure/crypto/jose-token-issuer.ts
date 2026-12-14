import { createHash, randomBytes } from 'node:crypto';
import { importPKCS8, SignJWT, type CryptoKey } from 'jose';
import {
  JWT_AUDIENCE,
  JWT_ISSUER,
  type AccessTokenClaims,
} from '@bookstore/contracts';
import type { TokenIssuer } from '../../domain/ports.js';

const ALG = 'RS256';
const REFRESH_TOKEN_BYTES = 32;

export interface JoseTokenIssuerOptions {
  privateKeyPem: string;
  keyId: string;
  ttlSeconds: number;
}

export class JoseTokenIssuer implements TokenIssuer {
  private readonly key: Promise<CryptoKey>;

  constructor(private readonly options: JoseTokenIssuerOptions) {
    this.key = importPKCS8(options.privateKeyPem, ALG);
  }

  async signAccessToken(
    claims: AccessTokenClaims,
  ): Promise<{ token: string; expiresIn: number }> {
    const { ttlSeconds, keyId } = this.options;
    const token = await new SignJWT({
      email: claims.email,
      role: claims.role,
      emailVerified: claims.emailVerified,
    })
      .setProtectedHeader({ alg: ALG, kid: keyId })
      .setSubject(claims.sub)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${ttlSeconds}s`)
      .sign(await this.key);
    return { token, expiresIn: ttlSeconds };
  }

  newRefreshToken(): { token: string; hash: string } {
    const token = randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
    return { token, hash: this.hashRefreshToken(token) };
  }

  /** SHA-256 basta: el token ya es aleatorio de 256 bits, no hace falta un hash lento. */
  hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
