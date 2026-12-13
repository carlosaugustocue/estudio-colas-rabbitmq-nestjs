import { Module, type DynamicModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import {
  RabbitMQModule,
  type RabbitMQConfig,
} from '@golevelup/nestjs-rabbitmq';
import {
  EXCHANGES,
  EXCHANGE_TYPES,
  type ServiceName,
} from '@bookstore/contracts';
import { AccessTokenVerifier, loadPem } from '@bookstore/common';
import {
  ACCESS_TOKEN_VERIFIER,
  RpcIdentityInterceptor,
} from './identity/rpc-identity.interceptor.js';
import { MessageConsumer } from './consumer.js';
import { deadLetterQueueName } from './dead-letter.js';
import {
  RETRY_DELAYS_MS,
  timerQueueName,
  retryQueueArguments,
  retryQueueName,
} from './retry-policy.js';
import {
  EventPublisher,
  MESSAGING_SERVICE_NAME,
} from './event-publisher.service.js';
import { buildRabbitUri } from './rabbitmq-uri.js';

export interface MessagingModuleOptions {
  service: ServiceName;
  /**
   * Colas que consume el servicio. Para cada una se declaran `<cola>.dlq`
   * (enlazada al DLX) y sus colas de espera para reintentos
   * (`<cola>.retry.1s`, `.5s`, `.30s`). Deben empezar por `<service>.`: es
   * lo único que el usuario de RabbitMQ del servicio puede crear.
   */
  consumerQueues?: readonly string[];
  /**
   * Colas de espera para temporizadores (ver EventPublisher.publishDelayed):
   * nadie las consume; al caducar, cada mensaje pasa a `target`.
   */
  /**
   * Colas de temporizadores sin consumidores: cada mensaje espera el plazo de
   * la variable `delaySecondsEnv` y vuelve a `target`. La cola real se llama
   * `timerQueueName(queue, plazo)`, una por plazo.
   */
  timerQueues?: readonly {
    queue: string;
    target: string;
    delaySecondsEnv: string;
  }[];
}

const CONNECTION_TIMEOUT_MS = 20_000;

/** Variable de entorno con la contraseña de RabbitMQ del servicio, ej. RABBITMQ_ORDERS_PASSWORD. */
export const rabbitPasswordEnvKey = (service: ServiceName): string =>
  `RABBITMQ_${service.toUpperCase()}_PASSWORD`;

function buildRabbitConfig(
  config: ConfigService,
  options: MessagingModuleOptions,
): RabbitMQConfig {
  const { service, consumerQueues = [], timerQueues = [] } = options;
  return {
    uri: buildRabbitUri({
      user: service,
      password: config.getOrThrow<string>(rabbitPasswordEnvKey(service)),
      host: config.getOrThrow<string>('RABBITMQ_HOST'),
      port: config.getOrThrow<number>('RABBITMQ_PORT'),
      vhost: config.getOrThrow<string>('RABBITMQ_VHOST'),
    }),
    connectionManagerOptions: {
      connectionOptions: { clientProperties: { connection_name: service } },
    },
    prefetchCount: config.get<number>('RABBITMQ_PREFETCH', 10),
    // Los exchanges los crea infra/rabbitmq/init.sh; aquí solo se verifica que existan.
    exchanges: Object.values(EXCHANGES).map((name) => ({
      name,
      type: EXCHANGE_TYPES[name],
      createExchangeIfNotExists: false,
    })),
    queues: [
      ...consumerQueues.flatMap((queue) => [
        {
          name: deadLetterQueueName(queue),
          options: { durable: true },
          exchange: EXCHANGES.DEAD_LETTER,
          routingKey: queue,
        },
        ...RETRY_DELAYS_MS.map((delayMs) => ({
          name: retryQueueName(queue, delayMs),
          options: {
            durable: true,
            arguments: retryQueueArguments(queue, delayMs),
          },
        })),
      ]),
      ...timerQueues.map(({ queue, target, delaySecondsEnv }) => {
        const delayMs = config.getOrThrow<number>(delaySecondsEnv) * 1000;
        return {
          name: timerQueueName(queue, delayMs),
          options: {
            durable: true,
            arguments: {
              'x-queue-type': 'classic',
              'x-message-ttl': delayMs,
              'x-dead-letter-exchange': '',
              'x-dead-letter-routing-key': target,
            },
          },
        };
      }),
    ],
    defaultPublishOptions: { persistent: true },
    connectionInitOptions: { wait: true, timeout: CONNECTION_TIMEOUT_MS },
    enableDirectReplyTo: true,
  };
}

@Module({})
export class MessagingModule {
  static forService(options: MessagingModuleOptions): DynamicModule {
    return {
      module: MessagingModule,
      global: true,
      imports: [
        RabbitMQModule.forRootAsync({
          imports: [ConfigModule],
          inject: [ConfigService],
          useFactory: (config: ConfigService) =>
            buildRabbitConfig(config, options),
        }),
      ],
      providers: [
        { provide: MESSAGING_SERVICE_NAME, useValue: options.service },
        EventPublisher,
        MessageConsumer,
        // Identidad firmada: verifica el token del usuario en cada RPC con
        // `actor`. Sin la llave pública, el servicio no arranca.
        {
          provide: ACCESS_TOKEN_VERIFIER,
          inject: [ConfigService],
          useFactory: (config: ConfigService) =>
            new AccessTokenVerifier(
              loadPem((key) => config.get<string>(key), 'JWT_PUBLIC_KEY'),
            ),
        },
        { provide: APP_INTERCEPTOR, useClass: RpcIdentityInterceptor },
      ],
      exports: [
        RabbitMQModule,
        EventPublisher,
        MessageConsumer,
        MESSAGING_SERVICE_NAME,
      ],
    };
  }
}
