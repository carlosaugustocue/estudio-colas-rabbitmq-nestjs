# Librería online: NestJS + RabbitMQ

Proyecto de estudio: una plataforma de comercio electrónico de libros hecha con
microservicios que se comunican por colas. Incluye catálogo, inventario, pedidos,
promociones, pagos independientes con fallos simulados, notificaciones push y seguridad.

La arquitectura completa y el plan por fases están en [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

## Estado

| Fase | Contenido | Estado |
|---|---|---|
| 0 | Monorepo, infraestructura Docker, librerías base, gateway con health y ping | ✅ |
| 1 | auth + JWT y roles en el gateway | ⏳ |
| 2 | Catálogo e inventario | — |
| 3 | Pedido completo con saga y pagos | — |
| 4 | Fallos de pago, reintentos, DLQ, idempotencia | — |
| 5 | Promociones | — |
| 6 | Push y email | — |
| 7 | Observabilidad, tests e2e, hardening | — |

## Requisitos

- Node 22+, pnpm
- Docker con Docker Compose

## Puesta en marcha

```bash
pnpm install
./scripts/generate-env.sh   # crea .env con contraseñas aleatorias (solo la primera vez)
pnpm infra:up               # RabbitMQ, Postgres, Redis, Mailpit
pnpm start:gateway          # api-gateway en modo watch
```

## Qué puedes ver

| Qué | Dónde |
|---|---|
| Panel de RabbitMQ (usuario/clave `RABBITMQ_ADMIN_*` de `.env`) | http://localhost:15672 |
| Estado del gateway, RabbitMQ y Redis | http://localhost:3000/api/health |
| Bandeja de correos de prueba | http://localhost:8025 |
| Postgres (una base por servicio) | `localhost:5440` |

### Prueba de punta a punta

```bash
curl -i -X POST -H 'x-correlation-id: mi-prueba-0001' localhost:3000/api/diagnostics/ping
```

El gateway publica `system.ping` en `bookstore.events`, la cola `gateway.system-ping`
lo recibe, y el log muestra el mismo `correlationId` desde la petición HTTP hasta el
consumidor. Si el mensaje es inválido, termina en `gateway.system-ping.dlq`.

## Comandos

| Comando | Qué hace |
|---|---|
| `pnpm test` | Tests unitarios (Vitest) |
| `pnpm typecheck` | Verificación de tipos de todo el monorepo |
| `pnpm lint` | oxlint |
| `pnpm build api-gateway` | Compila una app |
| `pnpm infra:down` | Detiene la infraestructura (los datos quedan en volúmenes) |

## Estructura

```
apps/api-gateway     Entrada HTTP: health, diagnóstico (más servicios en las siguientes fases)
libs/contracts       Exchanges, metadatos de mensajes y contratos de eventos (Zod)
libs/messaging       Conexión RabbitMQ, publicador, metadatos, DLQ
libs/common          Validación de entorno y logs estructurados
infra/rabbitmq       init.sh: vhost, exchanges y un usuario por servicio
infra/postgres       Una base y un rol por servicio, aislados entre sí
```

## Seguridad aplicada desde la fase 0

- Contraseñas aleatorias en `.env` (fuera de git); el servicio no arranca si falta o es inválida una variable, y el error nunca muestra su valor.
- Un usuario de RabbitMQ por servicio: solo puede crear colas con su prefijo, y ningún servicio declara exchanges.
- Una base de datos por servicio: ningún rol puede conectarse a la base de otro.
- Puertos publicados solo en `127.0.0.1`.
- Helmet, CORS restringido y logs que ocultan contraseñas, tokens y tarjetas.
