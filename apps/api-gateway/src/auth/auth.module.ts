import { Module } from '@nestjs/common';
import { loadPem } from '@bookstore/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { HttpThrottlerGuard } from './http-throttler.guard.js';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';
import { AuthController } from './auth.controller.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { JWT_VERIFIER, JwtVerifier } from './jwt-verifier.js';
import { RolesGuard } from './roles.guard.js';
import { UsersController } from './users.controller.js';

@Module({
  imports: [
    // Límite general: 100 peticiones por minuto por IP (las rutas sensibles
    // bajan a 5). La cuenta vive en Redis: la comparten todas las instancias
    // del gateway y sobrevive a un reinicio.
    ThrottlerModule.forRootAsync({
      inject: [REDIS_CLIENT],
      useFactory: (redis: Redis) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: 100 }],
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
  ],
  controllers: [AuthController, UsersController],
  providers: [
    {
      provide: JWT_VERIFIER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new JwtVerifier(
          loadPem((key) => config.get<string>(key), 'JWT_PUBLIC_KEY'),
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
