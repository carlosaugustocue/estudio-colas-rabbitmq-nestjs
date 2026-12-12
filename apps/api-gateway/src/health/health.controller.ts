import { Controller, Get, Inject } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorService,
  type HealthCheckResult,
  type HealthIndicatorResult,
} from '@nestjs/terminus';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import type { Redis } from 'ioredis';
import { Public } from '../auth/decorators.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicators: HealthIndicatorService,
    private readonly amqp: AmqpConnection,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  @Get()
  @HealthCheck()
  check(): Promise<HealthCheckResult> {
    return this.health.check([
      () => this.checkRabbit(),
      () => this.checkRedis(),
    ]);
  }

  private checkRabbit(): HealthIndicatorResult {
    const indicator = this.indicators.check('rabbitmq');
    return this.amqp.connected
      ? indicator.up()
      : indicator.down({ message: 'Sin conexión' });
  }

  private async checkRedis(): Promise<HealthIndicatorResult> {
    const indicator = this.indicators.check('redis');
    try {
      return (await this.redis.ping()) === 'PONG'
        ? indicator.up()
        : indicator.down();
    } catch {
      return indicator.down({ message: 'Sin conexión' });
    }
  }
}
