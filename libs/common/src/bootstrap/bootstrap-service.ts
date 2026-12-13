import type { Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';

/**
 * Arranque de un servicio interno: atiende su trabajo por RabbitMQ, y el
 * servidor HTTP expone /health (y los webhooks en payments) en HTTP_HOST:
 * localhost en desarrollo, la red privada en contenedores.
 */
export async function bootstrapInternalService(
  module: Type<unknown>,
  portEnvKey: string,
  options: { rawBody?: boolean } = {},
): Promise<void> {
  // rawBody: guarda el cuerpo tal como llegó, necesario para verificar firmas HMAC.
  const app = await NestFactory.create(module, {
    bufferLogs: true,
    rawBody: options.rawBody ?? false,
  });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  const config = app.get(ConfigService);
  await app.listen(
    config.getOrThrow<number>(portEnvKey),
    config.get<string>('HTTP_HOST', '127.0.0.1'),
  );
}
