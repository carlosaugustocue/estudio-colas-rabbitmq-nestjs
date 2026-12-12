import { Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import {
  EXCHANGES,
  SYSTEM_EVENTS,
  SYSTEM_PING_SCHEMA_VERSION,
} from '@bookstore/contracts';
import { EventPublisher } from '@bookstore/messaging';
import { Public } from '../auth/decorators.js';

export interface PingAccepted {
  messageId: string;
  correlationId: string;
}

/** Solo existe fuera de producción (ver DiagnosticsModule). */
@Public()
@Controller('diagnostics')
export class DiagnosticsController {
  constructor(private readonly publisher: EventPublisher) {}

  /** Publica system.ping usando el correlationId de la petición HTTP: así se sigue de HTTP a la cola. */
  @Post('ping')
  @HttpCode(HttpStatus.ACCEPTED)
  async ping(@Req() req: IncomingMessage): Promise<PingAccepted> {
    const meta = await this.publisher.publish(
      EXCHANGES.EVENTS,
      SYSTEM_EVENTS.PING,
      { message: 'Hola desde el gateway', sentAt: new Date().toISOString() },
      {
        schemaVersion: SYSTEM_PING_SCHEMA_VERSION,
        correlationId: typeof req.id === 'string' ? req.id : undefined,
      },
    );
    return { messageId: meta.messageId, correlationId: meta.correlationId };
  }
}
