import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnOneInstance, WithoutOverlapping } from '@nestjs/locks';
import { Cron, CronExpression } from '@nestjs/schedule';
import { lt } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DATABASE } from '@bookstore/common';
import * as schema from '../database/schema.js';

/**
 * Un mensaje repetido llega, como mucho, minutos después (reintentos de
 * RabbitMQ y de las colas de espera): una semana de historial sobra.
 */
const INBOX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * La tabla de mensajes procesados (inbox) crecería sin límite. Cada hora se
 * borran las entradas viejas, en una sola instancia (lock en Postgres).
 */
@Injectable()
export class InboxCleanupJob {
  private readonly logger = new Logger(InboxCleanupJob.name);

  constructor(
    @Inject(DATABASE) private readonly db: NodePgDatabase<typeof schema>,
  ) {}

  @Cron(CronExpression.EVERY_HOUR, { name: 'inventory-inbox-cleanup' })
  @OnOneInstance({ key: 'inventory:inbox-cleanup' })
  @WithoutOverlapping({ key: 'inventory:inbox-cleanup' })
  async purge(): Promise<number> {
    const cutoff = new Date(Date.now() - INBOX_RETENTION_MS);
    const removed = await this.db
      .delete(schema.processedMessages)
      .where(lt(schema.processedMessages.processedAt, cutoff))
      .returning({ id: schema.processedMessages.messageId });
    if (removed.length > 0) {
      this.logger.log({ msg: 'Inbox depurado', removed: removed.length });
    }
    return removed.length;
  }
}
