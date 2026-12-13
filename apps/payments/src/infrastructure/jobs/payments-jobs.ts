import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnOneInstance, WithoutOverlapping } from '@nestjs/locks';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { PaymentsEnv } from '../../config/payments.env.js';
import { PAYMENTS_PORTS, type PaymentsRepository } from '../../domain/ports.js';
import { ReconciliationService } from '../../domain/reconciliation.service.js';

/** Los webhooks repetidos llegan, como mucho, 24 h después (Wompi): una semana sobra. */
const INBOX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Tareas programadas de payments. Con varias instancias, @OnOneInstance
 * (locks en Postgres) hace que cada una corra en una sola, y
 * @WithoutOverlapping evita que una vuelta lenta se pise con la siguiente.
 */
@Injectable()
export class PaymentsJobs {
  private readonly logger = new Logger(PaymentsJobs.name);

  constructor(
    private readonly reconciliation: ReconciliationService,
    @Inject(PAYMENTS_PORTS.REPOSITORY)
    private readonly payments: PaymentsRepository,
    private readonly config: ConfigService<PaymentsEnv, true>,
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS, { name: 'payments-reconciliation' })
  @OnOneInstance({ key: 'payments:reconciliation' })
  @WithoutOverlapping({ key: 'payments:reconciliation' })
  async reconcile(): Promise<void> {
    const seconds = this.config.get('PAYMENTS_RECONCILE_AFTER_SECONDS', {
      infer: true,
    });
    await this.reconciliation.reconcile(new Date(Date.now() - seconds * 1000));
  }

  @Cron(CronExpression.EVERY_HOUR, { name: 'payments-inbox-cleanup' })
  @OnOneInstance({ key: 'payments:inbox-cleanup' })
  @WithoutOverlapping({ key: 'payments:inbox-cleanup' })
  async purgeInbox(): Promise<void> {
    const removed = await this.payments.purgeInbox(
      new Date(Date.now() - INBOX_RETENTION_MS),
    );
    if (removed > 0) {
      this.logger.log({ msg: 'Inbox depurado', removed });
    }
  }
}
