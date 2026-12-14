import { generateKeyPairSync } from 'node:crypto';
import { decodeProtectedHeader, importSPKI, jwtVerify } from 'jose';
import { JWT_AUDIENCE, JWT_ISSUER } from '@bookstore/contracts';
import { Argon2PasswordHasher } from './argon2-password-hasher.js';
import { JoseTokenIssuer } from './jose-token-issuer.js';

describe('Argon2PasswordHasher', () => {
  const hasher = new Argon2PasswordHasher();

  it('usa argon2id con sal aleatoria: la misma clave da hashes distintos', async () => {
    const a = await hasher.hash('Correcta123');
    const b = await hasher.hash('Correcta123');

    expect(a.startsWith('$argon2id$')).toBe(true);
    expect(a).not.toBe(b);
  });

  it('verifica la clave correcta y rechaza la incorrecta', async () => {
    const hash = await hasher.hash('Correcta123');

    expect(await hasher.verify(hash, 'Correcta123')).toBe(true);
    expect(await hasher.verify(hash, 'Incorrecta123')).toBe(false);
  });

  it('devuelve false (no lanza) ante un hash corrupto', async () => {
    expect(await hasher.verify('no-es-un-hash', 'x')).toBe(false);
  });
});

describe('JoseTokenIssuer', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const issuer = new JoseTokenIssuer({
    privateKeyPem: privateKey,
    keyId: 'k1',
    ttlSeconds: 900,
  });

  it('firma un JWT RS256 que se verifica con la llave pública, con issuer, audience y claims', async () => {
    const { token, expiresIn } = await issuer.signAccessToken({
      sub: '11111111-1111-4111-8111-111111111111',
      email: 'ana@libros.co',
      role: 'ADMIN',
      emailVerified: true,
    });

    const { payload } = await jwtVerify(
      token,
      await importSPKI(publicKey, 'RS256'),
      {
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      },
    );

    expect(expiresIn).toBe(900);
    expect(payload).toMatchObject({
      sub: '11111111-1111-4111-8111-111111111111',
      role: 'ADMIN',
      emailVerified: true,
    });
    expect(payload.exp! - payload.iat!).toBe(900);
    expect(decodeProtectedHeader(token)).toMatchObject({
      alg: 'RS256',
      kid: 'k1',
    });
  });

  it('genera refresh tokens aleatorios de 256 bits y guarda solo su hash SHA-256', () => {
    const a = issuer.newRefreshToken();
    const b = issuer.newRefreshToken();

    expect(a.token).not.toBe(b.token);
    expect(Buffer.from(a.token, 'base64url')).toHaveLength(32);
    expect(a.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(issuer.hashRefreshToken(a.token)).toBe(a.hash);
  });
});
