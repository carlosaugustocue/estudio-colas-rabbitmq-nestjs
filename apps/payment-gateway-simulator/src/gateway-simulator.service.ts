import { createHash, randomBytes } from 'node:crypto';
import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  Charge,
  CreateChargeRequest,
  CreateRefundRequest,
  Refund,
  TokenizeCardRequest,
} from '@bookstore/contracts';
import {
  SCENARIOS,
  brandOf,
  isExpired,
  passesLuhn,
  scenarioFor,
  type Scenario,
} from './cards.js';
import { WebhookSender } from './webhook-sender.js';

/** Cuánto "se cuelga" la pasarela con la tarjeta de timeout. */
const TIMEOUT_SCENARIO_MS = 30_000;
/** La tarjeta "flaky" falla con 500 las primeras veces para la misma Idempotency-Key. */
const FLAKY_FAILURES = 2;

interface StoredToken {
  scenario: Scenario;
  last4: string;
  used: boolean;
}

interface StoredCharge {
  charge: Charge;
  requestHash: string;
}

export interface TokenResponse {
  id: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

const newId = (prefix: string): string =>
  `${prefix}_${randomBytes(12).toString('hex')}`;

const gatewayError = (status: HttpStatus, error: string, message: string) =>
  new HttpException({ error, message }, status);

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Pasarela de pagos de mentira, con todo en memoria. Se comporta como una
 * real: tokeniza tarjetas, exige Idempotency-Key, responde "processing" y
 * avisa el resultado después, por webhook firmado.
 */
@Injectable()
export class GatewaySimulatorService {
  private readonly logger = new Logger('PaymentGatewaySimulator');
  private readonly tokens = new Map<string, StoredToken>();
  private readonly charges = new Map<string, Charge>();
  private readonly byIdempotencyKey = new Map<string, StoredCharge>();
  private readonly flakyAttempts = new Map<string, number>();
  private readonly refunds = new Map<string, Refund>();
  private readonly refundsByKey = new Map<string, string>();
  private readonly scenarioByCharge = new Map<string, Scenario>();

  constructor(
    private readonly webhooks: WebhookSender,
    private readonly config: ConfigService,
  ) {}

  /** El número de tarjeta llega aquí y no sale de aquí: solo se guarda su escenario y los 4 últimos. */
  tokenize(card: TokenizeCardRequest): TokenResponse {
    if (!passesLuhn(card.number)) {
      throw gatewayError(
        HttpStatus.BAD_REQUEST,
        'invalid_number',
        'Número de tarjeta inválido',
      );
    }
    if (isExpired(card.expMonth, card.expYear, new Date())) {
      throw gatewayError(
        HttpStatus.BAD_REQUEST,
        'expired_card',
        'La tarjeta está vencida',
      );
    }
    const id = newId('tok');
    const last4 = card.number.slice(-4);
    this.tokens.set(id, {
      scenario: scenarioFor(card.number),
      last4,
      used: false,
    });
    return {
      id,
      brand: brandOf(card.number),
      last4,
      expMonth: card.expMonth,
      expYear: card.expYear,
    };
  }

  async createCharge(
    idempotencyKey: string,
    request: CreateChargeRequest,
  ): Promise<{ created: boolean; charge: Charge }> {
    const requestHash = createHash('sha256')
      .update(JSON.stringify(request))
      .digest('hex');
    const previous = this.byIdempotencyKey.get(idempotencyKey);
    if (previous) {
      // Reintento del comercio: se devuelve el mismo cargo, no se cobra otra vez.
      if (previous.requestHash !== requestHash) {
        throw gatewayError(
          HttpStatus.CONFLICT,
          'idempotency_key_reused',
          'La Idempotency-Key ya se usó con otros datos',
        );
      }
      return {
        created: false,
        charge: this.charges.get(previous.charge.id) ?? previous.charge,
      };
    }

    const token = this.tokens.get(request.token);
    if (!token) {
      throw gatewayError(
        HttpStatus.BAD_REQUEST,
        'invalid_token',
        'Token de pago desconocido',
      );
    }
    if (token.used) {
      throw gatewayError(
        HttpStatus.BAD_REQUEST,
        'token_already_used',
        'El token ya se usó',
      );
    }
    await this.misbehave(token.scenario, idempotencyKey);

    token.used = true;
    const charge: Charge = {
      id: newId('ch'),
      status: 'processing',
      amountCents: request.amountCents,
      currency: request.currency,
      failureCode: null,
      metadata: request.metadata,
    };
    this.charges.set(charge.id, charge);
    this.byIdempotencyKey.set(idempotencyKey, { charge, requestHash });
    this.scenarioByCharge.set(charge.id, token.scenario);
    this.logger.log({
      msg: 'Cargo creado',
      chargeId: charge.id,
      scenario: token.scenario,
    });
    void this.settleLater(charge.id, token.scenario);
    return { created: true, charge };
  }

  getCharge(id: string): Charge {
    const charge = this.charges.get(id);
    if (!charge) {
      throw gatewayError(
        HttpStatus.NOT_FOUND,
        'not_found',
        'Cargo no encontrado',
      );
    }
    return charge;
  }

  /**
   * Devuelve el dinero de un cargo aprobado (total). Idempotente por
   * Idempotency-Key; el resultado llega por webhook, como el del cobro.
   */
  createRefund(
    idempotencyKey: string,
    request: CreateRefundRequest,
  ): { created: boolean; refund: Refund } {
    const previous = this.refundsByKey.get(idempotencyKey);
    if (previous) {
      const refund = this.refunds.get(previous);
      if (refund) return { created: false, refund };
    }
    const charge = this.getCharge(request.chargeId);
    if (charge.status !== 'succeeded') {
      throw gatewayError(
        HttpStatus.BAD_REQUEST,
        'charge_not_refundable',
        'Solo se devuelve un cargo aprobado',
      );
    }
    if (request.amountCents !== charge.amountCents) {
      throw gatewayError(
        HttpStatus.BAD_REQUEST,
        'amount_mismatch',
        'Solo se admiten devoluciones totales',
      );
    }
    const alreadyRefunded = [...this.refunds.values()].some(
      (r) => r.chargeId === charge.id && r.status !== 'failed',
    );
    if (alreadyRefunded) {
      throw gatewayError(
        HttpStatus.BAD_REQUEST,
        'charge_already_refunded',
        'El cargo ya fue devuelto',
      );
    }
    const refund: Refund = {
      id: newId('re'),
      chargeId: charge.id,
      status: 'pending',
      amountCents: request.amountCents,
      metadata: charge.metadata,
    };
    this.refunds.set(refund.id, refund);
    this.refundsByKey.set(idempotencyKey, refund.id);
    this.logger.log({ msg: 'Devolución creada', refundId: refund.id });
    void this.settleRefundLater(refund.id);
    return { created: true, refund };
  }

  getRefund(id: string): Refund {
    const refund = this.refunds.get(id);
    if (!refund) {
      throw gatewayError(
        HttpStatus.NOT_FOUND,
        'not_found',
        'Devolución no encontrada',
      );
    }
    return refund;
  }

  private async settleRefundLater(refundId: string): Promise<void> {
    await delay(this.config.get<number>('SIMULATOR_WEBHOOK_DELAY_MS', 300));
    const current = this.refunds.get(refundId);
    if (!current) return;
    const fails =
      this.scenarioByCharge.get(current.chargeId) === SCENARIOS.REFUND_FAILS;
    const settled: Refund = {
      ...current,
      status: fails ? 'failed' : 'succeeded',
    };
    this.refunds.set(refundId, settled);
    await this.webhooks.send({
      id: newId('evt'),
      type: fails ? 'refund.failed' : 'refund.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: settled,
    });
  }

  /** Fallos de infraestructura de la pasarela: payments los reintenta con espera. */
  private async misbehave(
    scenario: Scenario,
    idempotencyKey: string,
  ): Promise<void> {
    if (scenario === SCENARIOS.TIMEOUT) {
      await delay(TIMEOUT_SCENARIO_MS);
      throw gatewayError(
        HttpStatus.GATEWAY_TIMEOUT,
        'timeout',
        'La pasarela no respondió a tiempo',
      );
    }
    if (scenario === SCENARIOS.FLAKY) {
      const attempts = (this.flakyAttempts.get(idempotencyKey) ?? 0) + 1;
      this.flakyAttempts.set(idempotencyKey, attempts);
      if (attempts <= FLAKY_FAILURES) {
        throw gatewayError(
          HttpStatus.INTERNAL_SERVER_ERROR,
          'processing_error',
          `Error interno de la pasarela (intento ${attempts})`,
        );
      }
    }
  }

  /** Unos milisegundos después, el banco "responde" y la pasarela avisa por webhook. */
  private async settleLater(
    chargeId: string,
    scenario: Scenario,
  ): Promise<void> {
    await delay(this.config.get<number>('SIMULATOR_WEBHOOK_DELAY_MS', 300));
    const current = this.charges.get(chargeId);
    if (!current) return;
    const declined = scenario === SCENARIOS.DECLINE;
    const settled: Charge = {
      ...current,
      status: declined ? 'failed' : 'succeeded',
      failureCode: declined ? 'insufficient_funds' : null,
    };
    this.charges.set(chargeId, settled);

    const event = {
      id: newId('evt'),
      type: declined
        ? ('charge.failed' as const)
        : ('charge.succeeded' as const),
      created: Math.floor(Date.now() / 1000),
      data: settled,
    };
    if (scenario === SCENARIOS.LOST_WEBHOOK) {
      this.logger.warn({ msg: 'Webhook "perdido" a propósito', chargeId });
      return;
    }
    await this.webhooks.send(event);
    if (scenario === SCENARIOS.DUPLICATE_WEBHOOK) {
      // Las pasarelas reales a veces entregan el mismo webhook más de una vez.
      await this.webhooks.send(event);
    }
  }
}
