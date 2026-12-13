import { describe, expect, it, vi } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import type { JwtVerifier } from './jwt-verifier.js';
import { RolesGuard } from './roles.guard.js';

/** Un mensaje del WebSocket no trae petición HTTP: los guards de HTTP lo dejan pasar. */
const wsContext = {
  getType: () => 'ws',
  switchToHttp: () => {
    throw new Error('no es HTTP');
  },
  getHandler: () => undefined,
  getClass: () => undefined,
} as unknown as ExecutionContext;

describe('guards globales con mensajes de WebSocket', () => {
  it('JwtAuthGuard no busca cabeceras HTTP', async () => {
    const verify = vi.fn();
    const guard = new JwtAuthGuard(
      { getAllAndOverride: vi.fn() } as unknown as Reflector,
      { verify } as unknown as JwtVerifier,
    );
    await expect(guard.canActivate(wsContext)).resolves.toBe(true);
    expect(verify).not.toHaveBeenCalled();
  });

  it('RolesGuard tampoco', () => {
    const guard = new RolesGuard({
      getAllAndOverride: vi.fn(),
    } as unknown as Reflector);
    expect(guard.canActivate(wsContext)).toBe(true);
  });
});
