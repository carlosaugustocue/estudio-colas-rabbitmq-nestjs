import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ResilienceService } from '@nestjs/resilience';
import type { PaymentProviderName } from '@bookstore/contracts';
import {
  activeProviders,
  type PaymentsEnv,
} from '../../config/payments.env.js';
import type {
  PaymentProvider,
  PaymentProviderRegistry,
} from '../../domain/payment-provider.js';
import { gatewayPolicyOptions } from './gateway-http.js';
import { SimulatorProvider } from './simulator.provider.js';
import { StripeProvider } from './stripe.provider.js';
import { WompiProvider } from './wompi/wompi.provider.js';

/**
 * Elige y construye las estrategias de pago según la configuración. El
 * resto del servicio solo ve la interfaz PaymentProvider: cambiar de
 * pasarela es cambiar PAYMENT_PROVIDER, sin tocar el dominio.
 */
@Injectable()
export class ConfiguredProviderRegistry implements PaymentProviderRegistry {
  private readonly logger = new Logger(ConfiguredProviderRegistry.name);
  private readonly providers: Map<PaymentProviderName, PaymentProvider>;
  readonly active: PaymentProvider;

  constructor(
    config: ConfigService<PaymentsEnv, true>,
    resilience: ResilienceService,
  ) {
    const env = (name: keyof PaymentsEnv) =>
      config.get(name, { infer: true }) as string;
    const policy = (name: PaymentProviderName) =>
      resilience.create(gatewayPolicyOptions(name), `gateway:${name}`);

    const build: Record<PaymentProviderName, () => PaymentProvider> = {
      simulator: () =>
        new SimulatorProvider(
          {
            baseUrl: env('PAYMENT_GATEWAY_URL'),
            apiKey: env('PAYMENT_GATEWAY_API_KEY'),
            webhookSecret: env('PAYMENT_WEBHOOK_SECRET'),
          },
          policy('simulator'),
        ),
      wompi: () =>
        new WompiProvider(
          {
            baseUrl: env('WOMPI_BASE_URL'),
            publicKey: env('WOMPI_PUBLIC_KEY'),
            privateKey: env('WOMPI_PRIVATE_KEY'),
            eventsSecret: env('WOMPI_EVENTS_SECRET'),
            integritySecret: env('WOMPI_INTEGRITY_SECRET'),
          },
          policy('wompi'),
        ),
      stripe: () =>
        new StripeProvider(
          {
            apiUrl: env('STRIPE_API_URL'),
            secretKey: env('STRIPE_SECRET_KEY'),
            publishableKey: env('STRIPE_PUBLISHABLE_KEY'),
            webhookSecret: env('STRIPE_WEBHOOK_SECRET'),
          },
          policy('stripe'),
        ),
    };

    const names = activeProviders({
      PAYMENT_PROVIDER: config.get('PAYMENT_PROVIDER', { infer: true }),
      PAYMENT_PROVIDERS_ENABLED: config.get('PAYMENT_PROVIDERS_ENABLED', {
        infer: true,
      }),
    });
    this.providers = new Map(names.map((name) => [name, build[name]()]));
    const active = this.providers.get(
      config.get('PAYMENT_PROVIDER', { infer: true }),
    );
    if (!active) throw new Error('La pasarela activa no quedó configurada');
    this.active = active;
    this.logger.log({
      msg: 'Pasarelas de pago configuradas',
      active: active.name,
      enabled: names,
    });
  }

  get(name: PaymentProviderName): PaymentProvider | null {
    return this.providers.get(name) ?? null;
  }
}
