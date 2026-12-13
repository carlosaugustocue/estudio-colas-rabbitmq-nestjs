import { Injectable, Logger } from '@nestjs/common';
import { RabbitRPC } from '@golevelup/nestjs-rabbitmq';
import {
  PAYMENTS_RPC,
  checkoutConfigRequestSchema,
  rpcFail,
  rpcOk,
  type CheckoutConfig,
  type RpcResult,
} from '@bookstore/contracts';
import { handleRpc, rpcSubscription } from '@bookstore/messaging';
import { GatewayUnavailableError } from '../../domain/payment-provider.js';
import { PaymentsService } from '../../domain/payments.service.js';

@Injectable()
export class PaymentsRpcHandlers {
  private readonly logger = new Logger(PaymentsRpcHandlers.name);

  constructor(private readonly payments: PaymentsService) {}

  /** Lo que el navegador necesita para tokenizar la tarjeta con la pasarela activa. */
  @RabbitRPC(rpcSubscription(PAYMENTS_RPC.CHECKOUT_CONFIG))
  checkoutConfig(payload: unknown): Promise<RpcResult<CheckoutConfig>> {
    return handleRpc(
      this.logger,
      PAYMENTS_RPC.CHECKOUT_CONFIG,
      checkoutConfigRequestSchema,
      payload ?? {},
      async () => {
        try {
          return rpcOk(await this.payments.checkoutConfig());
        } catch (error: unknown) {
          if (error instanceof GatewayUnavailableError) {
            return rpcFail('UNAVAILABLE', 'La pasarela de pagos no responde');
          }
          throw error;
        }
      },
    );
  }
}
