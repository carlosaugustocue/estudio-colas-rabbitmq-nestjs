import { passthroughUnitOfWork } from '@bookstore/common';
import type { AuthSession, RpcResult } from '@bookstore/contracts';
import { AuthService } from './auth.service.js';
import { SECURITY_POLICY } from './security-policy.js';
import {
  FakeClock,
  FakeHasher,
  FakeTokens,
  InMemoryRefreshTokens,
  InMemoryUsers,
  RecordingEvents,
} from './testing/fakes.js';

const PASSWORD = 'Correcta123';

function setup() {
  const deps = {
    users: new InMemoryUsers(),
    refreshTokens: new InMemoryRefreshTokens(),
    hasher: new FakeHasher(),
    tokens: new FakeTokens(),
    events: new RecordingEvents(),
    clock: new FakeClock(),
  };
  const service = new AuthService(
    deps.users,
    deps.refreshTokens,
    deps.hasher,
    deps.tokens,
    deps.events,
    deps.clock,
    passthroughUnitOfWork,
  );
  return { service, ...deps };
}

function unwrap<T>(result: RpcResult<T>): T {
  if (!result.ok)
    throw new Error(`Se esperaba ok y llegó ${result.error.code}`);
  return result.data;
}

async function registered(
  s: ReturnType<typeof setup>,
  email = 'ana@libros.co',
): Promise<AuthSession> {
  return unwrap(
    await s.service.register({
      email,
      password: PASSWORD,
      fullName: 'Ana Pérez',
    }),
  );
}

describe('AuthService.register', () => {
  it('crea un CUSTOMER, guarda solo el hash, publica user.registered y devuelve sesión', async () => {
    const s = setup();
    const session = await registered(s);

    expect(session.user).toMatchObject({
      email: 'ana@libros.co',
      role: 'CUSTOMER',
    });
    expect(session.user).not.toHaveProperty('passwordHash');
    expect(s.users.rows.get(session.user.id)?.passwordHash).toBe(
      `hashed:${PASSWORD}`,
    );
    expect(s.events.registered).toEqual([session.user.id]);
    expect(session.refreshToken).toBeTruthy();
  });

  it('rechaza un email ya registrado', async () => {
    const s = setup();
    await registered(s);

    const result = await s.service.register({
      email: 'ana@libros.co',
      password: PASSWORD,
      fullName: 'Otra',
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'EMAIL_TAKEN' } });
  });
});

describe('AuthService.login', () => {
  it('inicia sesión con credenciales correctas', async () => {
    const s = setup();
    await registered(s);

    const session = unwrap(
      await s.service.login({ email: 'ana@libros.co', password: PASSWORD }),
    );

    expect(session.accessToken).toContain('CUSTOMER');
  });

  it('da el mismo error si el email no existe o si la clave es incorrecta (no revela qué cuentas existen)', async () => {
    const s = setup();
    await registered(s);

    const noUser = await s.service.login({
      email: 'nadie@libros.co',
      password: PASSWORD,
    });
    const badPass = await s.service.login({
      email: 'ana@libros.co',
      password: 'Incorrecta1',
    });

    expect(noUser).toEqual(badPass);
    expect(noUser).toMatchObject({
      ok: false,
      error: { code: 'INVALID_CREDENTIALS' },
    });
  });

  it('verifica un hash aunque el usuario no exista, para que el tiempo de respuesta no lo delate', async () => {
    const s = setup();

    await s.service.login({ email: 'nadie@libros.co', password: PASSWORD });

    expect(s.hasher.verifyCalls).toHaveLength(1);
  });

  it(`bloquea la cuenta tras ${SECURITY_POLICY.MAX_FAILED_LOGINS} intentos fallidos, incluso con la clave correcta`, async () => {
    const s = setup();
    await registered(s);
    for (let i = 0; i < SECURITY_POLICY.MAX_FAILED_LOGINS; i++) {
      await s.service.login({
        email: 'ana@libros.co',
        password: 'Incorrecta1',
      });
    }

    const result = await s.service.login({
      email: 'ana@libros.co',
      password: PASSWORD,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'ACCOUNT_LOCKED' },
    });
  });

  it('desbloquea la cuenta cuando pasa el tiempo de bloqueo', async () => {
    const s = setup();
    await registered(s);
    for (let i = 0; i < SECURITY_POLICY.MAX_FAILED_LOGINS; i++) {
      await s.service.login({
        email: 'ana@libros.co',
        password: 'Incorrecta1',
      });
    }
    s.clock.advance(SECURITY_POLICY.LOCK_DURATION_MS + 1);

    expect(
      (await s.service.login({ email: 'ana@libros.co', password: PASSWORD }))
        .ok,
    ).toBe(true);
  });

  it('reinicia el contador de fallos tras un login correcto', async () => {
    const s = setup();
    const { user } = await registered(s);
    await s.service.login({ email: 'ana@libros.co', password: 'Incorrecta1' });

    await s.service.login({ email: 'ana@libros.co', password: PASSWORD });

    expect(s.users.rows.get(user.id)?.failedLoginAttempts).toBe(0);
  });
});

describe('AuthService.refresh (rotación de refresh tokens)', () => {
  it('entrega un par nuevo y el token usado deja de servir', async () => {
    const s = setup();
    const { refreshToken } = await registered(s);

    const next = unwrap(await s.service.refresh({ refreshToken }));

    expect(next.refreshToken).not.toBe(refreshToken);
    expect(
      (await s.service.refresh({ refreshToken: next.refreshToken })).ok,
    ).toBe(true);
  });

  it('si un token ya usado se reutiliza (posible robo), revoca toda la familia de la sesión', async () => {
    const s = setup();
    const { refreshToken: stolen } = await registered(s);
    const legit = unwrap(await s.service.refresh({ refreshToken: stolen }));

    const reuse = await s.service.refresh({ refreshToken: stolen });

    expect(reuse).toMatchObject({
      ok: false,
      error: { code: 'INVALID_REFRESH_TOKEN' },
    });
    expect(
      (await s.service.refresh({ refreshToken: legit.refreshToken })).ok,
    ).toBe(false);
  });

  it('rechaza un refresh token vencido', async () => {
    const s = setup();
    const { refreshToken } = await registered(s);
    s.clock.advance(SECURITY_POLICY.REFRESH_TOKEN_TTL_MS + 1);

    expect((await s.service.refresh({ refreshToken })).ok).toBe(false);
  });

  it('rechaza un token desconocido', async () => {
    const s = setup();

    expect((await s.service.refresh({ refreshToken: 'y'.repeat(43) })).ok).toBe(
      false,
    );
  });
});

describe('AuthService.logout', () => {
  it('revoca la sesión: su refresh token deja de servir', async () => {
    const s = setup();
    const { refreshToken } = await registered(s);

    await s.service.logout({ refreshToken });

    expect((await s.service.refresh({ refreshToken })).ok).toBe(false);
  });

  it('responde ok aunque el token no exista (no da pistas)', async () => {
    const s = setup();

    expect((await s.service.logout({ refreshToken: 'z'.repeat(43) })).ok).toBe(
      true,
    );
  });
});

describe('AuthService.changeRole', () => {
  async function withAdmin(s: ReturnType<typeof setup>) {
    const admin = await registered(s, 'admin@libros.co');
    await s.users.updateRole(admin.user.id, 'ADMIN');
    const customer = await registered(s, 'cliente@libros.co');
    return { adminId: admin.user.id, customerId: customer.user.id };
  }

  it('un admin cambia el rol de otro usuario y se publica user.role-changed', async () => {
    const s = setup();
    const { adminId, customerId } = await withAdmin(s);

    const result = await s.service.changeRole({
      actorId: adminId,
      userId: customerId,
      role: 'WAREHOUSE',
    });

    expect(unwrap(result).role).toBe('WAREHOUSE');
    expect(s.events.roleChanges).toEqual([
      { userId: customerId, newRole: 'WAREHOUSE' },
    ]);
  });

  it('auth vuelve a verificar que quien lo pide sea ADMIN, aunque el gateway ya lo haya hecho', async () => {
    const s = setup();
    const { customerId } = await withAdmin(s);
    const other = await registered(s, 'otro@libros.co');

    const result = await s.service.changeRole({
      actorId: other.user.id,
      userId: customerId,
      role: 'ADMIN',
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('un admin no puede cambiar su propio rol (evita quedarse sin administradores)', async () => {
    const s = setup();
    const { adminId } = await withAdmin(s);

    const result = await s.service.changeRole({
      actorId: adminId,
      userId: adminId,
      role: 'CUSTOMER',
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('devuelve NOT_FOUND si el usuario destino no existe', async () => {
    const s = setup();
    const { adminId } = await withAdmin(s);

    const result = await s.service.changeRole({
      actorId: adminId,
      userId: '00000000-0000-4000-8000-000000000000',
      role: 'ADMIN',
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });
});
