import {
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { IncomingMessage } from 'node:http';
import { IS_PUBLIC, type AuthenticatedRequest } from './decorators.js';
import { BEARER } from '../rpc/actor-token.context.js';
import { JWT_VERIFIER, type JwtVerifier } from './jwt-verifier.js';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(JWT_VERIFIER) private readonly verifier: JwtVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Solo HTTP: el WebSocket de push se autentica con su propio mensaje `auth`.
    if (context.getType() !== 'http') {
      return true;
    }
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context
      .switchToHttp()
      .getRequest<IncomingMessage & AuthenticatedRequest>();
    const match = BEARER.exec(req.headers.authorization ?? '');
    const claims = match ? await this.verifier.verify(match[1]) : null;
    if (!claims) {
      throw new UnauthorizedException('Token ausente, inválido o vencido');
    }
    req.user = claims;
    return true;
  }
}
