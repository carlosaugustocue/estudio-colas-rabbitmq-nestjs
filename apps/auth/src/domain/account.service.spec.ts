import { SECURITY_POLICY } from './security-policy.js';
import { setupAuth, unwrap, type AuthSetup } from './testing/setup.js';

const PASSWORD = 'Correcta123';
const NEW_PASSWORD = 'NuevaClave456';

async function register(s: AuthSetup, email = 'ana@libros.co') {
  return unwrap(
    await s.service.register({ email, password: PASSWORD, fullName: 'Ana' }),
  );
}

/** El último enlace de ese tipo que "llegó al correo" del usuario. */
const lastLink = (
  s: AuthSetup,
  purpose: 'VERIFY_EMAIL' | 'RESET_PASSWORD',
): string => {
  const found = s.events.links.filter((l) => l.purpose === purpose).at(-1);
  if (!found) throw new Error(`no se envió ningún enlace ${purpose}`);
  return found.link.token;
};

const activeSessions = (s: AuthSetup, userId: string) =>
  [...s.refreshTokens.rows.values()].filter(
    (t) => t.userId === userId && !t.revokedAt,
  ).length;

describe('confirmar el email', () => {
  it('el registro envía el enlace; el token dice "no verificado" hasta usarlo', async () => {
    const s = setupAuth();
    const session = await register(s);
    expect(session.user.emailVerified).toBe(false);
    expect(session.accessToken).toContain(':unverified');
    // En la base solo queda el hash, nunca el código que viajó al correo.
    const token = lastLink(s, 'VERIFY_EMAIL');
    expect(s.accountTokens.rows[0].tokenHash).not.toBe(token);

    expect(await s.account.verifyEmail({ token })).toMatchObject({
      ok: true,
      data: { emailVerified: true },
    });
    const refreshed = unwrap(
      await s.service.refresh({ refreshToken: session.refreshToken }),
    );
    expect(refreshed.accessToken).toContain(':verified');
  });

  it('un enlace sirve una sola vez y vence a las 24 horas', async () => {
    const s = setupAuth();
    await register(s);
    const token = lastLink(s, 'VERIFY_EMAIL');
    unwrap(await s.account.verifyEmail({ token }));
    expect(await s.account.verifyEmail({ token })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_LINK' },
    });

    const late = setupAuth();
    await register(late);
    late.clock.advance(SECURITY_POLICY.VERIFY_EMAIL_TTL_MS + 1);
    expect(
      await late.account.verifyEmail({ token: lastLink(late, 'VERIFY_EMAIL') }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_LINK' } });
  });

  it('reenviar invalida el enlace anterior y tiene límite por hora', async () => {
    const s = setupAuth();
    const { user } = await register(s);
    const first = lastLink(s, 'VERIFY_EMAIL');

    unwrap(await s.account.resendVerification({ actorId: user.id }));
    expect(await s.account.verifyEmail({ token: first })).toMatchObject({
      ok: false,
    });

    // El registro ya contó como el primero de la hora.
    unwrap(await s.account.resendVerification({ actorId: user.id }));
    expect(
      await s.account.resendVerification({ actorId: user.id }),
    ).toMatchObject({ ok: false, error: { code: 'TOO_MANY_REQUESTS' } });

    s.clock.advance(60 * 60 * 1000 + 1);
    expect(
      await s.account.resendVerification({ actorId: user.id }),
    ).toMatchObject({ ok: true });
  });

  it('no reenvía si ya está confirmado', async () => {
    const s = setupAuth();
    const { user } = await register(s);
    unwrap(await s.account.verifyEmail({ token: lastLink(s, 'VERIFY_EMAIL') }));
    expect(
      await s.account.resendVerification({ actorId: user.id }),
    ).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
  });
});

describe('restablecer la contraseña', () => {
  it('responde igual exista o no la cuenta, y solo envía correo si existe', async () => {
    const s = setupAuth();
    await register(s);
    const existing = await s.account.requestPasswordReset({
      email: 'ana@libros.co',
    });
    const missing = await s.account.requestPasswordReset({
      email: 'nadie@libros.co',
    });
    expect(existing).toEqual(missing);
    expect(
      s.events.links.filter((l) => l.purpose === 'RESET_PASSWORD'),
    ).toHaveLength(1);
  });

  it('pasado el límite por hora sigue respondiendo igual, pero ya no envía correos', async () => {
    const s = setupAuth();
    await register(s);
    for (let i = 0; i < SECURITY_POLICY.MAX_ACCOUNT_EMAILS_PER_HOUR + 2; i++) {
      expect(
        await s.account.requestPasswordReset({ email: 'ana@libros.co' }),
      ).toMatchObject({ ok: true });
    }
    expect(
      s.events.links.filter((l) => l.purpose === 'RESET_PASSWORD'),
    ).toHaveLength(SECURITY_POLICY.MAX_ACCOUNT_EMAILS_PER_HOUR);
  });

  it('cambia la contraseña, cierra todas las sesiones, confirma el email y avisa', async () => {
    const s = setupAuth();
    const { user } = await register(s);
    await s.service.login({ email: 'ana@libros.co', password: PASSWORD });
    expect(activeSessions(s, user.id)).toBe(2);

    await s.account.requestPasswordReset({ email: 'ana@libros.co' });
    unwrap(
      await s.account.resetPassword({
        token: lastLink(s, 'RESET_PASSWORD'),
        newPassword: NEW_PASSWORD,
      }),
    );

    expect(activeSessions(s, user.id)).toBe(0);
    expect(
      await s.service.login({ email: 'ana@libros.co', password: PASSWORD }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_CREDENTIALS' } });
    const session = unwrap(
      await s.service.login({ email: 'ana@libros.co', password: NEW_PASSWORD }),
    );
    expect(session.user.emailVerified).toBe(true);
    expect(s.events.passwordChanges).toEqual([
      { userId: user.id, via: 'RESET' },
    ]);
  });

  it('el enlace vence a los 30 minutos y no sirve dos veces', async () => {
    const s = setupAuth();
    await register(s);
    await s.account.requestPasswordReset({ email: 'ana@libros.co' });
    const token = lastLink(s, 'RESET_PASSWORD');
    s.clock.advance(SECURITY_POLICY.RESET_PASSWORD_TTL_MS + 1);
    expect(
      await s.account.resetPassword({ token, newPassword: NEW_PASSWORD }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_LINK' } });

    await s.account.requestPasswordReset({ email: 'ana@libros.co' });
    const fresh = lastLink(s, 'RESET_PASSWORD');
    unwrap(
      await s.account.resetPassword({
        token: fresh,
        newPassword: NEW_PASSWORD,
      }),
    );
    expect(
      await s.account.resetPassword({
        token: fresh,
        newPassword: 'OtraMas789x',
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_LINK' } });
  });

  it('un enlace de verificar email no sirve para restablecer la contraseña', async () => {
    const s = setupAuth();
    await register(s);
    expect(
      await s.account.resetPassword({
        token: lastLink(s, 'VERIFY_EMAIL'),
        newPassword: NEW_PASSWORD,
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_LINK' } });
  });

  it('quita el bloqueo por intentos fallidos', async () => {
    const s = setupAuth();
    await register(s);
    for (let i = 0; i < SECURITY_POLICY.MAX_FAILED_LOGINS; i++) {
      await s.service.login({ email: 'ana@libros.co', password: 'Mala12345x' });
    }
    await s.account.requestPasswordReset({ email: 'ana@libros.co' });
    unwrap(
      await s.account.resetPassword({
        token: lastLink(s, 'RESET_PASSWORD'),
        newPassword: NEW_PASSWORD,
      }),
    );
    expect(
      await s.service.login({ email: 'ana@libros.co', password: NEW_PASSWORD }),
    ).toMatchObject({ ok: true });
  });
});

describe('cambiar la contraseña con la sesión iniciada', () => {
  it('pide la actual, cierra las otras sesiones y devuelve una nueva', async () => {
    const s = setupAuth();
    const { user, refreshToken: otherDevice } = await register(s);

    expect(
      await s.account.changePassword({
        actorId: user.id,
        currentPassword: 'NoEsEsta123',
        newPassword: NEW_PASSWORD,
      }),
    ).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });

    const session = unwrap(
      await s.account.changePassword({
        actorId: user.id,
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      }),
    );
    expect(
      await s.service.refresh({ refreshToken: otherDevice }),
    ).toMatchObject({ ok: false });
    expect(
      await s.service.refresh({ refreshToken: session.refreshToken }),
    ).toMatchObject({ ok: true });
    expect(s.events.passwordChanges).toEqual([
      { userId: user.id, via: 'CHANGE' },
    ]);
  });

  it('la nueva debe ser distinta de la actual', async () => {
    const s = setupAuth();
    const { user } = await register(s);
    expect(
      await s.account.changePassword({
        actorId: user.id,
        currentPassword: PASSWORD,
        newPassword: PASSWORD,
      }),
    ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  });
});
