import type { Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';

/**
 * Arranque de un servicio interno: atiende su trabajo por RabbitMQ, y el
 * servidor HTTP solo expone /health en localhost (no accesible desde fuera).
 */
export async function bootstrapInternalService(
  module: Type<unknown>,
  portEnvKey: string,
): Promise<void> {
  const app = await NestFactory.create(module, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  await app.listen(
    app.get(ConfigService).getOrThrow<number>(portEnvKey),
    '127.0.0.1',
  );
}
