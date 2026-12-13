import {
  applyDecorators,
  createParamDecorator,
  SetMetadata,
  type ExecutionContext,
} from '@nestjs/common';
import { ApiSecurity } from '@nestjs/swagger';
import type { AccessTokenClaims, Role } from '@bookstore/contracts';

export const IS_PUBLIC = 'auth:isPublic';
export const REQUIRED_ROLES = 'auth:roles';

/**
 * Todas las rutas exigen token salvo las marcadas como públicas. En la
 * documentación, `security: [{}]` dice que la ruta no pide token.
 */
export const Public = (): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(IS_PUBLIC, true), ApiSecurity({}));

export const Roles = (...roles: Role[]): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_ROLES, roles);

export interface AuthenticatedRequest {
  user?: AccessTokenClaims;
  id?: unknown;
}

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AccessTokenClaims => {
    const user = ctx.switchToHttp().getRequest<AuthenticatedRequest>().user;
    if (!user) {
      throw new Error('CurrentUser usado en una ruta pública');
    }
    return user;
  },
);

/** correlationId de la petición (lo asigna el logger a partir de x-correlation-id). */
export const CorrelationId = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string | undefined => {
    const id = ctx.switchToHttp().getRequest<AuthenticatedRequest>().id;
    return typeof id === 'string' ? id : undefined;
  },
);
