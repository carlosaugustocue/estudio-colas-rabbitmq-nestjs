import { Module, type DynamicModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  RabbitMQModule,
  type RabbitMQConfig,
} from '@golevelup/nestjs-rabbitmq';
import {
  EXCHANGES,
  EXCHANGE_TYPES,
  type ServiceName,
} from '@bookstore/contracts';
import { deadLetterQueueName } from './dead-letter.js';
import {
  EventPublisher,
  MESSAGING_SERVICE_NAME,
} from './event-publisher.service.js';
import { buildRabbitUri } from './rabbitmq-uri.js';

export interface MessagingModuleOptions {
  service: ServiceName;
  /**
   * Colas del servicio que tienen DLQ. Para cada una se declara `<cola>.dlq`
   * enlazada al DLX. Las colas deben empezar por `<service>.`: es lo único
   * que el usuario de RabbitMQ del servicio puede crear.
   */
  deadLetterQueues?: readonly string[];
}

const CONNECTION_TIMEOUT_MS = 20_000;

/** Variable de entorno con la contraseña de RabbitMQ del servicio, ej. RABBITMQ_ORDERS_PASSWORD. */
export const rabbitPasswordEnvKey = (service: ServiceName): string =>
  `RABBITMQ_${service.toUpperCase()}_PASSWORD`;

function buildRabbitConfig(
  config: ConfigService,
  options: MessagingModuleOptions,
): RabbitMQConfig {
  const { service, deadLetterQueues = [] } = options;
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
    queues: deadLetterQueues.map((queue) => ({
      name: deadLetterQueueName(queue),
      options: { durable: true },
      exchange: EXCHANGES.DEAD_LETTER,
      routingKey: queue,
    })),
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
      ],
      exports: [RabbitMQModule, EventPublisher],
    };
  }
}
