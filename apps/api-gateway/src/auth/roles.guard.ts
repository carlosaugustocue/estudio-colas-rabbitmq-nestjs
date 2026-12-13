import {
  ForbiddenException,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Role } from '@bookstore/contracts';
import { REQUIRED_ROLES, type AuthenticatedRequest } from './decorators.js';

export function hasRequiredRole(
  role: Role,
  required: readonly Role[] | undefined,
): boolean {
  return !required || required.length === 0 || required.includes(role);
}

/** Se ejecuta después de JwtAuthGuard: req.user ya está verificado. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // Solo HTTP: el WebSocket de push se autentica con su propio mensaje `auth`.
    if (context.getType() !== 'http') {
      return true;
    }
    const required = this.reflector.getAllAndOverride<Role[] | undefined>(
      REQUIRED_ROLES,
      [context.getHandler(), context.getClass()],
    );
    if (!required) {
      return true;
    }
    const user = context.switchToHttp().getRequest<AuthenticatedRequest>().user;
    if (!user || !hasRequiredRole(user.role, required)) {
      throw new ForbiddenException('No tienes permiso para esta acción');
    }
    return true;
  }
}
