import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import {
  MAX_REPLAY_BATCH,
  deadLettersRoutingKey,
  type AccessTokenClaims,
  type DeadLetterQueueInfo,
  type ReplayResult,
  type ServiceName,
} from '@bookstore/contracts';
import { CorrelationId, CurrentUser, Roles } from '../auth/decorators.js';
import { actorOf } from '../catalog/books.controller.js';
import { RpcClient } from '../rpc/rpc-client.js';

/** Servicios que tienen colas con DLQ y atienden su administración. */
export const DLQ_SERVICES = [
  'inventory',
  'orders',
  'promotions',
  'payments',
  'notifications',
] as const satisfies readonly ServiceName[];

const serviceParam = { schema: z.enum(DLQ_SERVICES) };

const replayBodySchema = z.object({
  queue: z.string().regex(/^[a-z]+(\.[a-z0-9-]+)+$/),
  limit: z.number().int().min(1).max(MAX_REPLAY_BATCH).default(10),
});

export interface ServiceDeadLetters {
  service: string;
  queues: DeadLetterQueueInfo[] | null;
  /** El servicio no respondió: sus colas no se pudieron consultar. */
  error: string | null;
}

/**
 * Cola de errores (DLQ) para el admin: ver qué mensajes fallaron en cada
 * servicio y devolverlos a su cola cuando el problema ya se corrigió.
 */
@Controller('admin/dead-letters')
@Roles('ADMIN')
export class DeadLettersController {
  private readonly logger = new Logger(DeadLettersController.name);

  constructor(private readonly rpc: RpcClient) {}

  @Get()
  async list(
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<ServiceDeadLetters[]> {
    // En paralelo, y un servicio caído no impide ver los demás.
    return Promise.all(
      DLQ_SERVICES.map(async (service) => {
        try {
          const queues = await this.rpc.call<DeadLetterQueueInfo[]>(
            deadLettersRoutingKey(service),
            { action: 'list', actor: actorOf(user) },
            correlationId,
          );
          return { service, queues, error: null };
        } catch {
          return { service, queues: null, error: 'Servicio no disponible' };
        }
      }),
    );
  }

  @Post(':service/replay')
  @HttpCode(HttpStatus.OK)
  replay(
    @CurrentUser() user: AccessTokenClaims,
    @Param('service', serviceParam) service: (typeof DLQ_SERVICES)[number],
    @Body({ schema: replayBodySchema }) body: z.infer<typeof replayBodySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<ReplayResult> {
    this.logger.warn({
      msg: 'Reenvío de DLQ solicitado',
      service,
      queue: body.queue,
      actorId: user.sub,
    });
    return this.rpc.call(
      deadLettersRoutingKey(service),
      { action: 'replay', actor: actorOf(user), ...body },
      correlationId,
    );
  }
}
