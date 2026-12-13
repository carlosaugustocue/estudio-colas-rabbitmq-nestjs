import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnOneInstance, WithoutOverlapping } from '@nestjs/locks';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PricingService } from '../../domain/pricing.service.js';

/**
 * Si orders apartó usos y cayó antes de crear el pedido (o de enviar el
 * comando de liberación), ningún evento order.* llegará nunca. Cada 5 minutos
 * se liberan los usos apartados hace demasiado, en una sola instancia.
 */
@Injectable()
export class StaleReservationsJob {
  private readonly ttlMs: number;

  constructor(
    private readonly pricing: PricingService,
    config: ConfigService,
  ) {
    this.ttlMs =
      config.getOrThrow<number>('PROMOTIONS_RESERVATION_TTL_SECONDS') * 1000;
  }

  @Cron(CronExpression.EVERY_5_MINUTES, {
    name: 'promotions-stale-reservations',
  })
  @OnOneInstance({ key: 'promotions:stale-reservations' })
  @WithoutOverlapping({ key: 'promotions:stale-reservations' })
  run(): Promise<number> {
    return this.pricing.releaseStale(new Date(Date.now() - this.ttlMs));
  }
}
