import { Inject, Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type WsResponse,
} from '@nestjs/websockets';
import { z } from 'zod';
import { PUSH_EVENTS } from '@bookstore/contracts';
import { JWT_VERIFIER, type JwtVerifier } from '../auth/jwt-verifier.js';
import { CLOSE_CODES, PushRegistry, type PushSocket } from './push-registry.js';

/** Tiempo para enviar el token después de conectar. */
export const AUTH_DEADLINE_MS = 10_000;

const authSchema = z.object({ token: z.string().min(1).max(4096) });

/**
 * Push en tiempo real: `ws://<gateway>/api/ws`.
 *
 * El navegador no puede poner cabeceras en un WebSocket, y el token en la URL
 * terminaría en logs. Por eso el cliente conecta y su primer mensaje es
 * `{ "event": "auth", "data": { "token": "<access token>" } }`. Sin eso en
 * 10 s, o con un token inválido, la conexión se cierra (4401). Se cierra
 * también cuando el token vence; el cliente puede enviar `auth` otra vez con
 * un token nuevo antes de eso para seguir conectado. Como no se usan cookies,
 * otra página no puede abrir el socket en nombre del usuario.
 */
@WebSocketGateway({ path: '/api/ws', maxPayload: 8 * 1024 })
export class PushGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(PushGateway.name);
  private readonly deadlines = new WeakMap<
    PushSocket,
    ReturnType<typeof setTimeout>
  >();

  constructor(
    private readonly registry: PushRegistry,
    @Inject(JWT_VERIFIER) private readonly verifier: JwtVerifier,
  ) {}

  handleConnection(client: PushSocket): void {
    const deadline = setTimeout(() => {
      if (!this.registry.isAuthenticated(client)) {
        client.close(CLOSE_CODES.UNAUTHORIZED, 'falta autenticar');
      }
    }, AUTH_DEADLINE_MS);
    deadline.unref();
    this.deadlines.set(client, deadline);
  }

  handleDisconnect(client: PushSocket): void {
    clearTimeout(this.deadlines.get(client));
    this.registry.remove(client);
  }

  @SubscribeMessage(PUSH_EVENTS.AUTH)
  async authenticate(
    @ConnectedSocket() client: PushSocket,
    @MessageBody() body: unknown,
  ): Promise<WsResponse<{ expiresAt: string }> | undefined> {
    const parsed = authSchema.safeParse(body);
    const verified = parsed.success
      ? await this.verifier.verifyWithExpiry(parsed.data.token)
      : null;
    if (!verified) {
      this.registry.remove(client);
      client.close(CLOSE_CODES.UNAUTHORIZED, 'token inválido');
      return undefined;
    }
    clearTimeout(this.deadlines.get(client));
    this.registry.authenticate(
      client,
      { userId: verified.claims.sub, role: verified.claims.role },
      verified.expiresAt,
    );
    this.logger.debug({ msg: 'Push conectado', userId: verified.claims.sub });
    return {
      event: PUSH_EVENTS.READY,
      data: { expiresAt: verified.expiresAt.toISOString() },
    };
  }
}
