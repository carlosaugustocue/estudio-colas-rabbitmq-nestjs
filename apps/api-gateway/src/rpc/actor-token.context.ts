import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Injectable, type NestMiddleware } from '@nestjs/common';

/** Mismo formato que acepta JwtAuthGuard. */
export const BEARER = /^Bearer ([A-Za-z0-9._-]+)$/;

/**
 * El access token de la petición HTTP en curso, para reenviarlo en las RPC
 * (header `x-actor-token`): así cada servicio comprueba por sí mismo la firma
 * de auth en vez de creerle al gateway. Vive en AsyncLocalStorage, sin pasar
 * por los controladores.
 */
@Injectable()
export class ActorTokenContext {
  private readonly storage = new AsyncLocalStorage<string>();

  run<T>(token: string, work: () => T): T {
    return this.storage.run(token, work);
  }

  get current(): string | undefined {
    return this.storage.getStore();
  }
}

/** Abre el contexto con el token del header Authorization, si lo hay. */
@Injectable()
export class ActorTokenMiddleware implements NestMiddleware {
  constructor(private readonly context: ActorTokenContext) {}

  use(req: IncomingMessage, _res: ServerResponse, next: () => void): void {
    const match = BEARER.exec(req.headers.authorization ?? '');
    if (!match) {
      next();
      return;
    }
    this.context.run(match[1], next);
  }
}
