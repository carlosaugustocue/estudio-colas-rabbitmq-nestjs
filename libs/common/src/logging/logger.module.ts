import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DynamicModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import type { ServiceName } from '@bookstore/contracts';

export const CORRELATION_HEADER = 'x-correlation-id';

const CORRELATION_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/**
 * Usa el x-correlation-id del cliente si tiene un formato seguro; si no, crea
 * uno nuevo. Lo devuelve en la respuesta para que el cliente lo pueda reportar.
 */
export function resolveCorrelationId(
  req: IncomingMessage,
  res: ServerResponse,
): string {
  const incoming = req.headers[CORRELATION_HEADER];
  const id =
    typeof incoming === 'string' && CORRELATION_ID_PATTERN.test(incoming)
      ? incoming
      : randomUUID();
  res.setHeader(CORRELATION_HEADER, id);
  return id;
}

/** Logs JSON estructurados (legibles con pino-pretty en desarrollo), sin datos sensibles. */
/** `service` aparece en cada línea de log: un servicio del sistema o un externo simulado. */
export function createLoggerModule(
  service: ServiceName | 'payment-gateway-simulator',
): DynamicModule {
  return LoggerModule.forRootAsync({
    imports: [ConfigModule],
    inject: [ConfigService],
    useFactory: (config: ConfigService) => {
      const isDev = config.get<string>('NODE_ENV') !== 'production';
      return {
        pinoHttp: {
          level: config.get<string>('LOG_LEVEL', 'info'),
          base: { service },
          genReqId: resolveCorrelationId,
          customProps: (req: IncomingMessage) => ({ correlationId: req.id }),
          redact: {
            paths: [
              'req.headers.authorization',
              'req.headers.cookie',
              'res.headers["set-cookie"]',
              '*.password',
              '*.token',
              '*["x-actor-token"]',
              '*.cardNumber',
            ],
            censor: '[REDACTED]',
          },
          ...(isDev
            ? {
                transport: {
                  target: 'pino-pretty',
                  options: { singleLine: true },
                },
              }
            : {}),
        },
      };
    },
  });
}
