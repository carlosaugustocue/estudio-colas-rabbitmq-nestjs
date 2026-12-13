import { StandardSchemaValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { WsAdapter } from '@nestjs/platform-ws';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { ApiGatewayModule } from './api-gateway.module.js';
import { setupApiDocs } from './openapi.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(
    ApiGatewayModule,
    { bufferLogs: true },
  );
  const config = app.get(ConfigService);

  // Detrás de un proxy, la IP real del cliente viene en X-Forwarded-For.
  app.set('trust proxy', config.getOrThrow<number>('TRUST_PROXY_HOPS'));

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
  if (config.getOrThrow<boolean>('API_DOCS_ENABLED')) {
    setupApiDocs(app);
  }

  await app.listen(config.getOrThrow<number>('GATEWAY_PORT'));
}

await bootstrap();
