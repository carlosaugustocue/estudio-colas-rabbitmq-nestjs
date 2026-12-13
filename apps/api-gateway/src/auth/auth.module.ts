import { readFileSync } from 'node:fs';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { HttpThrottlerGuard } from './http-throttler.guard.js';
import { AuthController } from './auth.controller.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { JWT_VERIFIER, JwtVerifier } from './jwt-verifier.js';
import { RolesGuard } from './roles.guard.js';
import { UsersController } from './users.controller.js';

@Module({
  imports: [
    // Límite general: 100 peticiones por minuto por IP. Memoria local por ahora;
    // con varias instancias del gateway pasaría a Redis.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 100 }]),
  ],
  controllers: [AuthController, UsersController],
  providers: [
    {
      provide: JWT_VERIFIER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new JwtVerifier(
          readFileSync(
            config.getOrThrow<string>('JWT_PUBLIC_KEY_PATH'),
            'utf8',
          ),
        ),
    },
    // Orden: primero el límite de peticiones, luego quién eres, luego qué puedes hacer.
    { provide: APP_GUARD, useClass: HttpThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [JWT_VERIFIER],
})
export class GatewayAuthModule {}
