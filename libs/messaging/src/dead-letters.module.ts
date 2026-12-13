import {
  Inject,
  Injectable,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import {
  EXCHANGES,
  deadLettersRequestSchema,
  deadLettersRoutingKey,
  rpcFail,
  rpcOk,
  type DeadLetterQueueInfo,
  type DeadLettersRequest,
  type ReplayResult,
  type RpcResult,
  type ServiceName,
} from '@bookstore/contracts';
import { deadLetterQueueName } from './dead-letter.js';
import { RETRY_ATTEMPT_HEADER } from './retry-policy.js';
import { handleRpc, rpcQueueName } from './rpc.js';

const DEAD_LETTERS_OPTIONS = Symbol('DEAD_LETTERS_OPTIONS');

export interface DeadLettersModuleOptions {
  service: ServiceName;
  /** Colas que consume el servicio; sus DLQ son `<cola>.dlq`. */
  queues: readonly string[];
}

/** Cabeceras que RabbitMQ y los reintentos añaden y que no deben viajar en la nueva entrega. */
const STRIPPED_HEADERS = [
  'x-death',
  'x-first-death-exchange',
  'x-first-death-queue',
  'x-first-death-reason',
  'x-last-death-exchange',
  'x-last-death-queue',
  'x-last-death-reason',
  RETRY_ATTEMPT_HEADER,
];

/**
 * Administración de las DLQ del servicio por RPC: ver cuántos mensajes hay
 * y devolverlos a su cola original una vez corregido el problema. Solo el
 * propio servicio puede leer sus colas (permisos de RabbitMQ), por eso cada
 * servicio atiende la suya y el gateway reparte las peticiones del admin.
 */
@Injectable()
export class DeadLettersService implements OnApplicationBootstrap {
  private readonly logger = new Logger(DeadLettersService.name);

  constructor(
    private readonly amqp: AmqpConnection,
    @Inject(DEAD_LETTERS_OPTIONS)
    private readonly options: DeadLettersModuleOptions,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const routingKey = deadLettersRoutingKey(this.options.service);
    await this.amqp.createRpc((payload: unknown) => this.handle(payload), {
      exchange: EXCHANGES.RPC,
      routingKey,
      queue: rpcQueueName(routingKey),
      queueOptions: { durable: true },
    });
  }

  handle(
    payload: unknown,
  ): Promise<RpcResult<DeadLetterQueueInfo[] | ReplayResult>> {
    return handleRpc(
      this.logger,
      'dead-letters',
      deadLettersRequestSchema,
      payload,
      (req) => this.dispatch(req),
    );
  }

  private async dispatch(
    req: DeadLettersRequest,
  ): Promise<RpcResult<DeadLetterQueueInfo[] | ReplayResult>> {
    // Defensa en profundidad: el gateway ya exige ADMIN.
    if (req.actor.role !== 'ADMIN') {
      return rpcFail('FORBIDDEN', 'Solo un administrador');
    }
    if (req.action === 'list') {
      return rpcOk(await this.list());
    }
    if (!this.options.queues.includes(req.queue)) {
      return rpcFail('NOT_FOUND', 'Cola desconocida');
    }
    return rpcOk(await this.replay(req.queue, req.limit, req.actor.id));
  }

  async list(): Promise<DeadLetterQueueInfo[]> {
    const channel = this.amqp.channel;
    return Promise.all(
      this.options.queues.map(async (queue) => {
        const info = await channel.checkQueue(deadLetterQueueName(queue));
        return { queue, messages: info.messageCount };
      }),
    );
  }

  /**
   * Mueve hasta `limit` mensajes de la DLQ a su cola. Primero publica la
   * copia (con confirmación del broker) y solo después borra el original:
   * si algo falla a la mitad, el mensaje queda duplicado, nunca perdido, y
   * los consumidores son idempotentes.
   */
  async replay(
    queue: string,
    limit: number,
    actorId: string,
  ): Promise<ReplayResult> {
    const channel = this.amqp.channel;
    const dlq = deadLetterQueueName(queue);
    let replayed = 0;
    while (replayed < limit) {
      const message = await channel.get(dlq, { noAck: false });
      if (message === false) break;
      try {
        const headers = Object.fromEntries(
          Object.entries(message.properties.headers ?? {}).filter(
            ([name]) => !STRIPPED_HEADERS.includes(name),
          ),
        );
        await this.amqp.publish('', queue, message.content, {
          ...message.properties,
          headers,
          persistent: true,
        });
        channel.ack(message);
        replayed++;
      } catch (error: unknown) {
        channel.nack(message, false, true);
        throw error;
      }
    }
    this.logger.warn({
      msg: 'Mensajes devueltos desde la DLQ',
      queue,
      replayed,
      actorId,
    });
    return { queue, replayed };
  }
}

@Module({})
export class DeadLettersModule {
  static forService(options: DeadLettersModuleOptions): DynamicModule {
    return {
      module: DeadLettersModule,
      providers: [
        { provide: DEAD_LETTERS_OPTIONS, useValue: options },
        DeadLettersService,
      ],
      exports: [DeadLettersService],
    };
  }
}
