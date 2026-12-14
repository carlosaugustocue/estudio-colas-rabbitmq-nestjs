import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TerminusModule } from '@nestjs/terminus';
import {
  PostgresModule,
  ServiceHealthController,
  createEnvValidator,
  createLoggerModule,
  loadPem,
} from '@bookstore/common';
import { MessagingModule, OutboxMessagingModule } from '@bookstore/messaging';
import { authEnvSchema } from './config/auth.env.js';
import { AccountService } from './domain/account.service.js';
import { AuthService } from './domain/auth.service.js';
import { SessionService } from './domain/session.service.js';
import { AUTH_PORTS, type Clock } from './domain/ports.js';
import { AdminSeeder } from './infrastructure/admin-seeder.js';
import { Argon2PasswordHasher } from './infrastructure/crypto/argon2-password-hasher.js';
import { JoseTokenIssuer } from './infrastructure/crypto/jose-token-issuer.js';
import { DrizzleAccountTokensRepository } from './infrastructure/database/drizzle-account-tokens.repository.js';
import { DrizzleRefreshTokensRepository } from './infrastructure/database/drizzle-refresh-tokens.repository.js';
import { DrizzleUsersRepository } from './infrastructure/database/drizzle-users.repository.js';
import { AuthRpcHandlers } from './infrastructure/messaging/auth-rpc.handlers.js';
import { RabbitAuthEventsPublisher } from './infrastructure/messaging/rabbit-auth-events.publisher.js';
import * as schema from './infrastructure/database/schema.js';

const systemClock: Clock = { now: () => new Date() };

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: createEnvValidator(authEnvSchema),
    }),
    createLoggerModule('auth'),
    MessagingModule.forService({ service: 'auth' }),
    OutboxMessagingModule.forService(),
    PostgresModule.forService({ service: 'auth', schema }),
    TerminusModule,
  ],
  controllers: [ServiceHealthController],
  providers: [
    AuthService,
    AccountService,
    SessionService,
    AuthRpcHandlers,
    AdminSeeder,
    { provide: AUTH_PORTS.USERS, useClass: DrizzleUsersRepository },
    {
      provide: AUTH_PORTS.REFRESH_TOKENS,
      useClass: DrizzleRefreshTokensRepository,
    },
    {
      provide: AUTH_PORTS.ACCOUNT_TOKENS,
      useClass: DrizzleAccountTokensRepository,
    },
    { provide: AUTH_PORTS.HASHER, useClass: Argon2PasswordHasher },
    { provide: AUTH_PORTS.EVENTS, useClass: RabbitAuthEventsPublisher },
    { provide: AUTH_PORTS.CLOCK, useValue: systemClock },
    {
      provide: AUTH_PORTS.TOKENS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new JoseTokenIssuer({
          privateKeyPem: loadPem(
            (key) => config.get<string>(key),
            'JWT_PRIVATE_KEY',
          ),
          keyId: config.getOrThrow<string>('JWT_KEY_ID'),
          ttlSeconds: config.getOrThrow<number>('JWT_ACCESS_TTL_SECONDS'),
        }),
    },
  ],
})
export class AuthModule {}
