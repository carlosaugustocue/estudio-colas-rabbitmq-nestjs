import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
} from '@nestjs/swagger';

export const API_DOCS_PATH = 'api/docs';

const DESCRIPTION = `API de la librería: catálogo, carrito, pedidos, pagos, promociones y
notificaciones. El gateway la expone por HTTP y habla con cada servicio por RabbitMQ.

**Autenticación.** Casi todas las rutas piden \`Authorization: Bearer <accessToken>\`.
Consíguelo con \`POST /api/auth/login\` y pégalo en el botón *Authorize*. Las rutas
públicas (catálogo, registro, login) no lo piden.

**Errores.** Las respuestas de error son \`{ statusCode, message, code }\`. \`429\` trae
\`Retry-After\`: login y registro admiten 5 peticiones por minuto; el resto, 100.

**Compra asíncrona.** \`POST /api/orders/checkout\` responde \`202\`: el pedido sigue la
saga (reserva → cobro → confirmación). Su estado llega por el WebSocket \`/api/ws\` o
consultando \`GET /api/orders/{id}\`.`;

/** El documento OpenAPI: los cuerpos y parámetros salen de los esquemas Zod. */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Librería: API gateway')
    .setDescription(DESCRIPTION)
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
    // Por defecto toda ruta pide token; las públicas lo anulan con @Public().
    .addSecurityRequirements('bearer')
    .build();
  return SwaggerModule.createDocument(app, config, {
    autoTagControllers: true,
  });
}

/** Swagger UI en /api/docs y el JSON en /api/docs-json (sin YAML). */
export function setupApiDocs(app: INestApplication): void {
  SwaggerModule.setup(API_DOCS_PATH, app, () => buildOpenApiDocument(app), {
    raw: ['json'],
    customSiteTitle: 'Librería · API',
    swaggerOptions: { persistAuthorization: false, tryItOutEnabled: true },
  });
}
