import { Controller, Get, Inject } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorService,
  type HealthCheckResult,
  type HealthIndicatorResult,
} from '@nestjs/terminus';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { sql } from 'drizzle-orm';
import {
  AUTH_DB,
  type AuthDatabase,
} from '../infrastructure/database/database.module.js';

@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicators: HealthIndicatorService,
    private readonly amqp: AmqpConnection,
    @Inject(AUTH_DB) private readonly db: AuthDatabase,
  ) {}

  @Get()
  @HealthCheck()
  check(): Promise<HealthCheckResult> {
    return this.health.check([
      () => this.checkRabbit(),
      () => this.checkDatabase(),
    ]);
  }

  private checkRabbit(): HealthIndicatorResult {
    const indicator = this.indicators.check('rabbitmq');
    return this.amqp.connected
      ? indicator.up()
      : indicator.down({ message: 'Sin conexión' });
  }

  private async checkDatabase(): Promise<HealthIndicatorResult> {
    const indicator = this.indicators.check('database');
    try {
      await this.db.execute(sql`select 1`);
      return indicator.up();
    } catch {
      return indicator.down({ message: 'Sin conexión' });
    }
  }
}
