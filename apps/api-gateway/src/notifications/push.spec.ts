import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationCreatedPayload } from '@bookstore/contracts';
import type { JwtVerifier } from '../auth/jwt-verifier.js';
import { AUTH_DEADLINE_MS, PushGateway } from './push.gateway.js';
import {
  CLOSE_CODES,
  MAX_SOCKETS_PER_USER,
  PushRegistry,
  type PushSocket,
} from './push-registry.js';

class FakeSocket implements PushSocket {
  readonly sent: unknown[] = [];
  closed: { code: number; reason: string } | null = null;
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
}

const ANA = '00000000-0000-4000-8000-0000000000a1';
const BETO = '00000000-0000-4000-8000-0000000000b2';
const inAnHour = () => new Date(Date.now() + 3_600_000);

const created = (
  recipient: NotificationCreatedPayload['recipient'],
): NotificationCreatedPayload => ({
  recipient,
  notification: {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'ORDER_CONFIRMED',
    title: 'Pedido confirmado',
    body: '…',
    data: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    readAt: null,
  },
});

describe('PushRegistry', () => {
  let registry: PushRegistry;
  beforeEach(() => {
    vi.useFakeTimers();
    registry = new PushRegistry();
  });
  afterEach(() => vi.useRealTimers());

  it('entrega solo al usuario destinatario, en todas sus pestañas', () => {
    const [ana1, ana2, beto] = [
      new FakeSocket(),
      new FakeSocket(),
      new FakeSocket(),
    ];
    registry.authenticate(ana1, { userId: ANA, role: 'CUSTOMER' }, inAnHour());
    registry.authenticate(ana2, { userId: ANA, role: 'CUSTOMER' }, inAnHour());
    registry.authenticate(beto, { userId: BETO, role: 'CUSTOMER' }, inAnHour());

    expect(registry.deliver(created({ userId: ANA }))).toBe(2);
    expect(ana1.sent[0]).toMatchObject({
      event: 'notification',
      data: { type: 'ORDER_CONFIRMED' },
    });
    expect(beto.sent).toHaveLength(0);
  });

  it('un aviso por rol llega a todos los conectados con ese rol', () => {
    const [admin, bodega, cliente] = [
      new FakeSocket(),
      new FakeSocket(),
      new FakeSocket(),
    ];
    registry.authenticate(admin, { userId: ANA, role: 'ADMIN' }, inAnHour());
    registry.authenticate(
      bodega,
      { userId: BETO, role: 'WAREHOUSE' },
      inAnHour(),
    );
    registry.authenticate(
      cliente,
      { userId: BETO, role: 'CUSTOMER' },
      inAnHour(),
    );
    expect(registry.deliver(created({ roles: ['ADMIN', 'WAREHOUSE'] }))).toBe(
      2,
    );
    expect(cliente.sent).toHaveLength(0);
  });

  it('cierra la conexión cuando vence el token, y renovar el token la mantiene', () => {
    const socket = new FakeSocket();
    registry.authenticate(
      socket,
      { userId: ANA, role: 'CUSTOMER' },
      new Date(Date.now() + 1000),
    );
    registry.authenticate(
      socket,
      { userId: ANA, role: 'CUSTOMER' },
      new Date(Date.now() + 5000),
    );
    vi.advanceTimersByTime(2000);
    expect(socket.closed).toBeNull();
    vi.advanceTimersByTime(4000);
    expect(socket.closed?.code).toBe(CLOSE_CODES.UNAUTHORIZED);
    expect(registry.size).toBe(0);
  });

  it(`más de ${MAX_SOCKETS_PER_USER} conexiones del mismo usuario: se cierra la más vieja`, () => {
    const sockets = Array.from(
      { length: MAX_SOCKETS_PER_USER + 1 },
      () => new FakeSocket(),
    );
    for (const s of sockets)
      registry.authenticate(s, { userId: ANA, role: 'CUSTOMER' }, inAnHour());
    expect(sockets[0]?.closed?.code).toBe(CLOSE_CODES.TOO_MANY_CONNECTIONS);
    expect(sockets.slice(1).every((s) => s.closed === null)).toBe(true);
    expect(registry.size).toBe(MAX_SOCKETS_PER_USER);
  });

  it('una conexión rota se limpia sin cortar la entrega a las demás', () => {
    const broken = new FakeSocket();
    broken.send = () => {
      throw new Error('EPIPE');
    };
    const ok = new FakeSocket();
    registry.authenticate(
      broken,
      { userId: ANA, role: 'CUSTOMER' },
      inAnHour(),
    );
    registry.authenticate(ok, { userId: ANA, role: 'CUSTOMER' }, inAnHour());
    expect(registry.deliver(created({ userId: ANA }))).toBe(1);
    expect(registry.size).toBe(1);
  });
});

describe('PushGateway', () => {
  let registry: PushRegistry;
  let verify: ReturnType<typeof vi.fn>;
  let gateway: PushGateway;

  beforeEach(() => {
    vi.useFakeTimers();
    registry = new PushRegistry();
    verify = vi.fn();
    gateway = new PushGateway(registry, {
      verifyWithExpiry: verify,
    } as unknown as JwtVerifier);
  });
  afterEach(() => vi.useRealTimers());

  it('con un token válido queda autenticado y responde ready', async () => {
    const socket = new FakeSocket();
    gateway.handleConnection(socket);
    const expiresAt = inAnHour();
    verify.mockResolvedValue({
      claims: { sub: ANA, email: 'a@b.co', role: 'CUSTOMER' },
      expiresAt,
    });
    const reply = await gateway.authenticate(socket, { token: 'jwt' });
    expect(reply).toEqual({
      event: 'ready',
      data: { expiresAt: expiresAt.toISOString() },
    });
    vi.advanceTimersByTime(AUTH_DEADLINE_MS + 1);
    expect(socket.closed).toBeNull();
  });

  it('token inválido o mensaje mal formado: cierra con 4401', async () => {
    for (const body of [{ token: 'falso' }, { nada: 1 }, 'texto']) {
      const socket = new FakeSocket();
      gateway.handleConnection(socket);
      verify.mockResolvedValue(null);
      expect(await gateway.authenticate(socket, body)).toBeUndefined();
      expect(socket.closed?.code).toBe(CLOSE_CODES.UNAUTHORIZED);
      expect(registry.isAuthenticated(socket)).toBe(false);
    }
  });

  it('sin autenticar a tiempo, la conexión se cierra', () => {
    const socket = new FakeSocket();
    gateway.handleConnection(socket);
    vi.advanceTimersByTime(AUTH_DEADLINE_MS + 1);
    expect(socket.closed?.code).toBe(CLOSE_CODES.UNAUTHORIZED);
  });
});
