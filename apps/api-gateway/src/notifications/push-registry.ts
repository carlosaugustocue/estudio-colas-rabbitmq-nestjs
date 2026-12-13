import { Injectable } from '@nestjs/common';
import {
  PUSH_EVENTS,
  type NotificationCreatedPayload,
  type Role,
} from '@bookstore/contracts';

/** Lo mínimo de un WebSocket que el registro necesita (así se prueba sin red). */
export interface PushSocket {
  send(data: string): void;
  close(code: number, reason: string): void;
}

/** Códigos de cierre propios (4000-4999 son para la aplicación). */
export const CLOSE_CODES = {
  UNAUTHORIZED: 4401,
  TOO_MANY_CONNECTIONS: 4429,
} as const;

/** Pestañas o dispositivos abiertos a la vez por usuario; la más vieja se cierra. */
export const MAX_SOCKETS_PER_USER = 5;

interface Session {
  userId: string;
  role: Role;
  openedAt: number;
  expiry: ReturnType<typeof setTimeout>;
}

/**
 * Conexiones autenticadas de ESTA instancia del gateway. Cada instancia recibe
 * todos los avisos (su propia cola) y entrega solo a quienes tiene conectados.
 */
@Injectable()
export class PushRegistry {
  private readonly sessions = new Map<PushSocket, Session>();
  private sequence = 0;

  /** Registra (o renueva, si ya estaba) la sesión; se cierra sola al vencer el token. */
  authenticate(
    socket: PushSocket,
    user: { userId: string; role: Role },
    expiresAt: Date,
  ): void {
    const previous = this.sessions.get(socket);
    if (previous) {
      clearTimeout(previous.expiry);
    }
    const expiry = setTimeout(
      () => this.close(socket, CLOSE_CODES.UNAUTHORIZED, 'token vencido'),
      Math.max(0, expiresAt.getTime() - Date.now()),
    );
    expiry.unref();
    this.sessions.set(socket, {
      ...user,
      openedAt: previous?.openedAt ?? ++this.sequence,
      expiry,
    });
    this.enforceLimit(user.userId);
  }

  isAuthenticated(socket: PushSocket): boolean {
    return this.sessions.has(socket);
  }

  remove(socket: PushSocket): void {
    const session = this.sessions.get(socket);
    if (session) {
      clearTimeout(session.expiry);
      this.sessions.delete(socket);
    }
  }

  /** Empuja el aviso a cada conexión destinataria. Devuelve a cuántas llegó. */
  deliver({ notification, recipient }: NotificationCreatedPayload): number {
    const message = JSON.stringify({
      event: PUSH_EVENTS.NOTIFICATION,
      data: notification,
    });
    let delivered = 0;
    for (const [socket, session] of this.sessions) {
      const isRecipient =
        'userId' in recipient
          ? recipient.userId === session.userId
          : recipient.roles.includes(session.role);
      if (!isRecipient) continue;
      try {
        socket.send(message);
        delivered += 1;
      } catch {
        this.remove(socket); // conexión rota: se limpia; el aviso sigue en la bandeja
      }
    }
    return delivered;
  }

  get size(): number {
    return this.sessions.size;
  }

  private enforceLimit(userId: string): void {
    const mine = [...this.sessions]
      .filter(([, s]) => s.userId === userId)
      .sort(([, a], [, b]) => a.openedAt - b.openedAt);
    for (const [socket] of mine.slice(0, -MAX_SOCKETS_PER_USER)) {
      this.close(
        socket,
        CLOSE_CODES.TOO_MANY_CONNECTIONS,
        'demasiadas conexiones',
      );
    }
  }

  private close(socket: PushSocket, code: number, reason: string): void {
    this.remove(socket);
    try {
      socket.close(code, reason);
    } catch {
      // ya estaba cerrada
    }
  }
}
