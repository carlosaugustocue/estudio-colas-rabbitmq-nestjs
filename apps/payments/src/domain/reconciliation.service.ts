import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  GatewayUnavailableError,
  type PaymentProviderRegistry,
} from './payment-provider.js';
import { PaymentsService } from './payments.service.js';
import {
  PAYMENTS_PORTS,
  type PaymentRecord,
  type PaymentsRepository,
} from './ports.js';

export interface ReconciliationReport {
  checked: number;
  resolved: number;
}

const BATCH_SIZE = 50;

/**
 * Los webhooks se pueden perder (la pasarela se rinde, nuestro endpoint
 * estuvo caído). Cada cierto tiempo se pregunta a la pasarela por los pagos
 * y devoluciones que llevan demasiado esperando, y se aplica lo que diga
 * por el mismo camino que un webhook (mismo inbox, mismos eventos).
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    @Inject(PAYMENTS_PORTS.REPOSITORY)
    private readonly payments: PaymentsRepository,
    @Inject(PAYMENTS_PORTS.PROVIDERS)
    private readonly providers: PaymentProviderRegistry,
    private readonly service: PaymentsService,
  ) {}

  async reconcile(olderThan: Date): Promise<ReconciliationReport> {
    const stale = await this.payments.findStale(olderThan, BATCH_SIZE);
    let resolved = 0;
    for (const payment of stale) {
      try {
        if (await this.reconcileOne(payment)) resolved++;
      } catch (error: unknown) {
        // Una pasarela caída no detiene la conciliación de las demás.
        const level =
          error instanceof GatewayUnavailableError ? 'warn' : 'error';
        this.logger[level]({
          msg: 'No se pudo conciliar un pago',
          paymentId: payment.id,
          err: error,
        });
      }
    }
    if (stale.length > 0) {
      this.logger.log({
        msg: 'Conciliación terminada',
        checked: stale.length,
        resolved,
      });
    }
    return { checked: stale.length, resolved };
  }

  private async reconcileOne(payment: PaymentRecord): Promise<boolean> {
    const provider = this.providers.get(payment.provider);
    if (!provider) return false;

    if (payment.status === 'PROCESSING' && payment.providerChargeId) {
      const charge = await provider.getCharge(payment.providerChargeId);
      if (charge.status !== 'succeeded' && charge.status !== 'failed') {
        return false;
      }
      const outcome = await this.service.onNotification({
        type: 'charge',
        eventId: `reconcile:${payment.providerChargeId}:${charge.status}`,
        paymentId: payment.id,
        chargeId: payment.providerChargeId,
        amountCents: payment.amountCents,
        outcome: charge.status,
        failureCode: charge.status === 'failed' ? charge.failureCode : null,
      });
      return outcome === 'applied';
    }

    if (payment.status === 'REFUND_PENDING' && payment.refundId) {
      const refund = await provider.getRefund(payment.refundId);
      if (refund.status !== 'succeeded' && refund.status !== 'failed') {
        return false;
      }
      const outcome = await this.service.onNotification({
        type: 'refund',
        eventId: `reconcile:${payment.refundId}:${refund.status}`,
        paymentId: payment.id,
        refundId: payment.refundId,
        outcome: refund.status,
        reason: refund.status === 'failed' ? refund.reason : null,
      });
      return outcome === 'applied';
    }
    return false;
  }
}
