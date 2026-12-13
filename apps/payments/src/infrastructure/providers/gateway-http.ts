import {
  ResilienceError,
  type ResiliencePolicy,
  type ResiliencePreset,
} from '@nestjs/resilience';
import { GatewayUnavailableError } from '../../domain/payment-provider.js';

/** Si la pasarela no contesta en este tiempo, se trata como caída (y se reintenta por la cola). */
export const GATEWAY_TIMEOUT = '10s' as const;

/**
 * Circuit breaker por pasarela: si la mitad de las últimas 10 llamadas
 * fallaron (timeout, 5xx, red), deja de llamarla 30 s y responde "no
 * disponible" al instante, sin hacer esperar 10 s a cada mensaje. Pasado ese
 * tiempo deja pasar unas pocas llamadas de prueba (half-open).
 */
export const gatewayPolicyOptions = (provider: string): ResiliencePreset => ({
  timeout: GATEWAY_TIMEOUT,
  retry: false,
  circuitBreaker: {
    name: `gateway:${provider}`,
    failureRateThreshold: 50,
    minimumCalls: 5,
    slidingWindow: { type: 'count', size: 10 },
    openDuration: '30s',
    halfOpenMaxCalls: 2,
  },
});

/**
 * Respuestas que no son culpa del pago sino nuestra o de la pasarela: la
 * llave no sirve (401/403) o nos limitaron (429). Reintentar más tarde puede
 * funcionar; dar el pago por rechazado sería injusto con el cliente.
 */
const RETRYABLE_CLIENT_STATUSES = new Set([401, 403, 408, 429]);

export interface GatewayResponse {
  status: number;
  body: unknown;
}

export interface GatewayRequest {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: string;
}

class GatewayServerError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
    this.name = 'GatewayServerError';
  }
}

/**
 * Llamada HTTP a una pasarela a través de su política de resiliencia.
 * Devuelve las respuestas 2xx y 4xx "de negocio" (tarjeta rechazada, token
 * inválido): esas no cuentan como fallo del circuito. Todo lo demás se
 * convierte en GatewayUnavailableError.
 */
export async function callGateway(
  policy: ResiliencePolicy,
  request: GatewayRequest,
): Promise<GatewayResponse> {
  try {
    return await policy.execute(async ({ signal }) => {
      const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        signal,
      });
      if (
        response.status >= 500 ||
        RETRYABLE_CLIENT_STATUSES.has(response.status)
      ) {
        throw new GatewayServerError(response.status);
      }
      const body: unknown = await response.json().catch(() => null);
      return { status: response.status, body };
    });
  } catch (error: unknown) {
    throw new GatewayUnavailableError(describe(error));
  }
}

function describe(error: unknown): string {
  if (error instanceof GatewayServerError) return error.message;
  if (error instanceof ResilienceError) return error.code;
  // Errores de red: nunca se incluye el mensaje completo (podría llevar la URL con datos).
  return error instanceof Error ? error.name : 'error de red';
}

export const isSuccess = (r: GatewayResponse): boolean =>
  r.status >= 200 && r.status < 300;

/** Lee un campo de un JSON desconocido sin confiar en su forma. */
export function pick(value: unknown, ...path: string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

export const pickString = (
  value: unknown,
  ...path: string[]
): string | null => {
  const found = pick(value, ...path);
  return typeof found === 'string' ? found : null;
};

/** Código de error seguro para guardar y anunciar: corto y sin datos del cliente. */
export function safeCode(raw: unknown, fallback: string): string {
  return typeof raw === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(raw)
    ? raw.toLowerCase()
    : fallback;
}
