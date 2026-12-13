import { Controller, Get } from '@nestjs/common';
import { PAYMENTS_RPC, type CheckoutConfig } from '@bookstore/contracts';
import { CorrelationId, Public } from '../auth/decorators.js';
import { RpcClient } from '../rpc/rpc-client.js';

/** Consultar los términos de Wompi puede tardar: se le da más que a un RPC normal. */
const CHECKOUT_CONFIG_TIMEOUT_MS = 12_000;

@Controller('payments')
export class PaymentsController {
  constructor(private readonly rpc: RpcClient) {}

  /**
   * Pública: lo que el navegador necesita para tokenizar la tarjeta con la
   * pasarela activa (llave pública, URL de tokenización y, con Wompi, los
   * términos que el cliente debe aceptar). Nunca incluye secretos.
   */
  @Public()
  @Get('config')
  config(@CorrelationId() correlationId?: string): Promise<CheckoutConfig> {
    return this.rpc.call(
      PAYMENTS_RPC.CHECKOUT_CONFIG,
      {},
      correlationId,
      CHECKOUT_CONFIG_TIMEOUT_MS,
    );
  }
}
