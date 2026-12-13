import { Inject, Injectable } from '@nestjs/common';
import {
  RESERVATION_EVENTS,
  type CommitStockCommand,
  type MessageMetadata,
  type ReleaseStockCommand,
  type RestockCommand,
  type ReserveStockCommand,
  type StockOrderRefPayload,
  type StockReservationFailedPayload,
  type StockReservedPayload,
} from '@bookstore/contracts';
import {
  INVENTORY_PORTS,
  type InventoryEventsPublisher,
  type ReservationsRepository,
  type ReservationOutcome,
} from './ports.js';
import { publishLowStockAlerts } from './stock-alerts.js';
import { traceFrom } from '@bookstore/messaging';

/** Nombre del consumidor de comandos en la tabla inbox. */
export const INVENTORY_COMMANDS_CONSUMER = 'inventory.commands';

/** Cuánto dura una reserva. Al vencer, la fase 4 la libera con un mensaje retrasado. */
export const RESERVATION_TTL_MS = 15 * 60 * 1000;

/**
 * La parte de la saga que le toca a inventory. Cada comando se responde con
 * un evento: orders no espera una respuesta directa, escucha el resultado.
 */
@Injectable()
export class ReservationsService {
  constructor(
    @Inject(INVENTORY_PORTS.RESERVATIONS)
    private readonly repository: ReservationsRepository,
    @Inject(INVENTORY_PORTS.EVENTS)
    private readonly events: InventoryEventsPublisher,
    @Inject(INVENTORY_PORTS.CLOCK) private readonly now: () => Date,
  ) {}

  async reserve(
    command: ReserveStockCommand,
    meta: MessageMetadata,
  ): Promise<string> {
    const expiresAt = new Date(this.now().getTime() + RESERVATION_TTL_MS);
    const outcome = await this.repository.reserve(
      command,
      this.inbox(meta),
      expiresAt,
    );
    const trace = traceFrom(meta);

    if (outcome.kind === 'reserved') {
      const payload: StockReservedPayload = {
        orderId: command.orderId,
        expiresAt: outcome.expiresAt.toISOString(),
      };
      await this.events.publish(RESERVATION_EVENTS.RESERVED, payload, trace);
      await publishLowStockAlerts(this.events, outcome.changes, trace);
    } else if (outcome.kind === 'failed') {
      const payload: StockReservationFailedPayload = {
        orderId: command.orderId,
        unavailable: outcome.unavailable,
      };
      await this.events.publish(
        RESERVATION_EVENTS.RESERVATION_FAILED,
        payload,
        trace,
      );
    }
    return outcome.kind;
  }

  async commit(
    command: CommitStockCommand,
    meta: MessageMetadata,
  ): Promise<ReservationOutcome> {
    const outcome = await this.repository.commit(
      command.orderId,
      this.inbox(meta),
      meta.correlationId,
    );
    await this.announce(outcome, RESERVATION_EVENTS.COMMITTED, command, meta);
    return outcome;
  }

  async release(
    command: ReleaseStockCommand,
    meta: MessageMetadata,
  ): Promise<ReservationOutcome> {
    const outcome = await this.repository.release(
      command.orderId,
      this.inbox(meta),
    );
    await this.announce(outcome, RESERVATION_EVENTS.RELEASED, command, meta);
    return outcome;
  }

  async restock(
    command: RestockCommand,
    meta: MessageMetadata,
  ): Promise<ReservationOutcome> {
    const outcome = await this.repository.restock(
      command.orderId,
      this.inbox(meta),
      meta.correlationId,
    );
    await this.announce(outcome, RESERVATION_EVENTS.RESTOCKED, command, meta);
    return outcome;
  }

  private async announce(
    outcome: ReservationOutcome,
    event: string,
    command: { orderId: string },
    meta: MessageMetadata,
  ): Promise<void> {
    if (outcome !== 'done') {
      return;
    }
    const payload: StockOrderRefPayload = { orderId: command.orderId };
    await this.events.publish(event, payload, traceFrom(meta));
  }

  private inbox(meta: MessageMetadata) {
    return { messageId: meta.messageId, consumer: INVENTORY_COMMANDS_CONSUMER };
  }
}
