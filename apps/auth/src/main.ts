import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import { AuthModule } from './auth.module.js';

/**
 * auth atiende sus operaciones por RPC sobre RabbitMQ. El servidor HTTP solo
 * expone /health y escucha en localhost: no es accesible desde fuera.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AuthModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  await app.listen(
    app.get(ConfigService).getOrThrow<number>('AUTH_PORT'),
    '127.0.0.1',
  );
}

await bootstrap();
