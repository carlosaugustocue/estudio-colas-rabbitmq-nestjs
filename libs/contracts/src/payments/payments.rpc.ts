import { z } from 'zod';

/** Pasarelas que payments sabe usar (patrón Strategy: se elige con PAYMENT_PROVIDER). */
export const PAYMENT_PROVIDERS = ['simulator', 'wompi', 'stripe'] as const;
export type PaymentProviderName = (typeof PAYMENT_PROVIDERS)[number];

export const PAYMENTS_RPC = {
  CHECKOUT_CONFIG: 'payments.checkout-config',
} as const;

/**
 * Lo que el navegador obtiene de la pasarela al tokenizar la tarjeta: el
 * número nunca pasa por nuestros servicios.
 * - simulator y Wompi: `tok_…` (Wompi además exige los tokens de aceptación
 *   de sus términos y del tratamiento de datos, que el cliente acepta en pantalla).
 * - Stripe: `pm_…` (PaymentMethod creado con Stripe.js).
 */
export const paymentMethodSchema = z.object({
  token: z
    .string()
    .regex(/^(tok|pm)_[A-Za-z0-9_]{8,128}$/, 'token de pago inválido'),
  acceptanceToken: z.string().min(20).max(2000).optional(),
  personalDataAuthToken: z.string().min(20).max(2000).optional(),
});
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

export interface AcceptanceDocument {
  token: string;
  /** PDF que el cliente debe poder leer antes de aceptar. */
  permalink: string;
}

/** Lo que el frontend necesita para cobrar con la pasarela activa. Nada secreto. */
export interface CheckoutConfig {
  provider: PaymentProviderName;
  /** Llave pública para tokenizar en el navegador (null en el simulador). */
  publicKey: string | null;
  /** Dónde tokeniza el navegador (simulador y Wompi); Stripe usa Stripe.js. */
  tokenizationUrl: string | null;
  currency: string;
  /** Solo Wompi: documentos que el cliente acepta, con sus tokens. */
  acceptance: {
    endUserPolicy: AcceptanceDocument;
    personalDataAuth: AcceptanceDocument;
  } | null;
}

export const checkoutConfigRequestSchema = z.object({});
