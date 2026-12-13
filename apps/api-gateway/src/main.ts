import { StandardSchemaValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { ApiGatewayModule } from './api-gateway.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(ApiGatewayModule, { bufferLogs: true });
  const config = app.get(ConfigService);

  app.useLogger(app.get(Logger));
  // WebSocket de push (/api/ws) en el mismo puerto HTTP, con la librería `ws`.
  app.useWebSocketAdapter(new WsAdapter(app));
  app.use(helmet());
  app.enableCors({
    origin: config.get<string[]>('CORS_ORIGINS', []),
    credentials: true,
  });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.enableShutdownHooks();

  await app.listen(config.getOrThrow<number>('GATEWAY_PORT'));
}

await bootstrap();
