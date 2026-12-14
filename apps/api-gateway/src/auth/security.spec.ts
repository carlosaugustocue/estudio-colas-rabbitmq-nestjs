import { generateKeyPairSync } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { importPKCS8, SignJWT } from 'jose';
import { JWT_AUDIENCE, JWT_ISSUER } from '@bookstore/contracts';
import { httpStatusForRpcError } from '../rpc/rpc-client.js';
import { JwtVerifier } from './jwt-verifier.js';
import { hasRequiredRole } from './roles.guard.js';

const keys = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

describe('JwtVerifier', () => {
  const trusted = keys();
  const verifier = new JwtVerifier(trusted.publicKey);
  const sub = '11111111-1111-4111-8111-111111111111';

  async function sign(
    privatePem: string,
    overrides: { iss?: string; aud?: string; exp?: string; role?: string } = {},
  ): Promise<string> {
    return new SignJWT({
      email: 'ana@libros.co',
      role: overrides.role ?? 'CUSTOMER',
    })
      .setProtectedHeader({ alg: 'RS256' })
      .setSubject(sub)
      .setIssuer(overrides.iss ?? JWT_ISSUER)
      .setAudience(overrides.aud ?? JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(overrides.exp ?? '15m')
      .sign(await importPKCS8(privatePem, 'RS256'));
  }

  it('acepta un token válido y devuelve los claims', async () => {
    const claims = await verifier.verify(await sign(trusted.privateKey));

    // Un token sin la marca (emitido antes de existir) cuenta como no verificado.
    expect(claims).toEqual({
      sub,
      email: 'ana@libros.co',
      role: 'CUSTOMER',
      emailVerified: false,
    });
  });

  it('rechaza un token firmado con otra llave (falsificado)', async () => {
    expect(await verifier.verify(await sign(keys().privateKey))).toBeNull();
  });

  it('rechaza tokens vencidos, de otro emisor o de otra audiencia', async () => {
    expect(
      await verifier.verify(await sign(trusted.privateKey, { exp: '-1s' })),
    ).toBeNull();
    expect(
      await verifier.verify(await sign(trusted.privateKey, { iss: 'otro' })),
    ).toBeNull();
    expect(
      await verifier.verify(await sign(trusted.privateKey, { aud: 'otra' })),
    ).toBeNull();
  });

  it('rechaza un token con un rol que no existe', async () => {
    expect(
      await verifier.verify(
        await sign(trusted.privateKey, { role: 'SUPERUSER' }),
      ),
    ).toBeNull();
  });

  it('rechaza el truco alg=none', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString(
      'base64url',
    );
    const body = Buffer.from(
      JSON.stringify({
        sub,
        role: 'ADMIN',
        iss: JWT_ISSUER,
        aud: JWT_AUDIENCE,
      }),
    ).toString('base64url');

    expect(await verifier.verify(`${header}.${body}.`)).toBeNull();
  });
});

describe('hasRequiredRole', () => {
  it('permite si la ruta no exige roles', () => {
    expect(hasRequiredRole('CUSTOMER', undefined)).toBe(true);
  });

  it('permite solo a los roles indicados', () => {
    expect(hasRequiredRole('ADMIN', ['ADMIN'])).toBe(true);
    expect(hasRequiredRole('CUSTOMER', ['ADMIN', 'WAREHOUSE'])).toBe(false);
  });
});

describe('httpStatusForRpcError', () => {
  it.each([
    ['VALIDATION_FAILED', HttpStatus.BAD_REQUEST],
    ['INVALID_CREDENTIALS', HttpStatus.UNAUTHORIZED],
    ['INVALID_REFRESH_TOKEN', HttpStatus.UNAUTHORIZED],
    ['ACCOUNT_LOCKED', HttpStatus.LOCKED],
    ['EMAIL_TAKEN', HttpStatus.CONFLICT],
    ['FORBIDDEN', HttpStatus.FORBIDDEN],
    ['NOT_FOUND', HttpStatus.NOT_FOUND],
    ['INTERNAL', HttpStatus.INTERNAL_SERVER_ERROR],
  ] as const)('%s → %i', (code, status) => {
    expect(httpStatusForRpcError(code)).toBe(status);
  });
});
