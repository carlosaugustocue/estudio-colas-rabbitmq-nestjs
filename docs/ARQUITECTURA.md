# Librería Online: plataforma de microservicios con NestJS y RabbitMQ

Proyecto de estudio que imita un sistema real de comercio electrónico de libros:
catálogo, inventario con varias bodegas, carrito, pedidos, promociones, un sistema de
pagos independiente (con fallos reales), notificaciones push y seguridad de punta a punta.

---

## 1. Vista general

```
                         ┌───────────────────────┐
  Web / Postman ───────► │      api-gateway      │  JWT, RBAC, rate limit, Swagger
  WebSocket (push) ◄──── │  (HTTP + WS gateway)  │
                         └──────────┬────────────┘
                     HTTP interno / RPC sobre RabbitMQ
   ┌──────────┬───────────┬─────────┴──┬────────────┬─────────────┬───────────────┐
   ▼          ▼           ▼            ▼            ▼             ▼               ▼
┌──────┐ ┌─────────┐ ┌───────────┐ ┌────────┐ ┌────────────┐ ┌──────────┐ ┌──────────────┐
│ auth │ │ catalog │ │ inventory │ │ orders │ │ promotions │ │ payments │ │ notifications│
└──┬───┘ └────┬────┘ └─────┬─────┘ └───┬────┘ └─────┬──────┘ └────┬─────┘ └──────┬───────┘
   │          │            │           │            │             │              │
   └──────────┴────────────┴─────┬─────┴────────────┴─────────────┴──────────────┘
                                 ▼
                    ┌──────────────────────────┐        ┌───────────────────────────┐
                    │         RabbitMQ         │        │  payment-gateway-simulator │
                    │ exchanges · colas · DLQ  │        │ (simula Wompi/Stripe:     │
                    └──────────────────────────┘        │  webhooks, rechazos,      │
                                                        │  timeouts)                │
  Cada servicio tiene su propia base PostgreSQL         └───────────────────────────┘
  Redis: carrito, idempotencia, rate limit, sesiones WS
```

**Principio clave:** ningún servicio lee la base de datos de otro. Se comunican solo por
mensajes (eventos y comandos) o por RPC cuando necesitan una respuesta inmediata.

---

## 2. Servicios

| Servicio | Responsabilidad | BD | Patrones que demuestra |
|---|---|---|---|
| **api-gateway** | Punto de entrada único: valida JWT, aplica roles, rate limit, enruta, expone WebSocket para push | — (Redis) | BFF, Guards, Throttler, WS |
| **auth** | Registro, login, refresh tokens, roles (`CUSTOMER`, `ADMIN`, `WAREHOUSE`), bloqueo por intentos fallidos | auth_db | JWT RS256, argon2, rotación de refresh token |
| **catalog** | Libros, autores, editoriales, categorías, búsqueda | catalog_db | Bloqueo optimista (versión), eventos `book.*` con el estado completo |
| **inventory** | Stock por bodega, **reservas con expiración**, kardex (movimientos), alertas de stock bajo | inventory_db | Copia local por eventos, inbox (idempotencia), UPDATE condicional, mensajes retrasados (TTL) |
| **orders** | Carrito, checkout, ciclo de vida del pedido, **orquestador de la saga** | orders_db (+ Redis) | Saga orquestada, Outbox, máquina de estados |
| **promotions** | Cupones, % por categoría, 2x1, combos, límite de usos por cliente, vigencias | promotions_db | RPC request/reply, motor de reglas |
| **payments** | **Independiente**: intentos de pago, idempotencia, reintentos, reembolsos, conciliación, webhooks firmados | payments_db | Idempotency key, Circuit breaker, Inbox, HMAC |
| **notifications** | Email (Mailpit), push en tiempo real (WebSocket), historial de notificaciones | notifications_db | Fan-out, consumidor desacoplado |
| **payment-gateway-simulator** | Imita una pasarela externa: aprueba, rechaza, tarda, se cae o duplica webhooks según la tarjeta de prueba | — | Sistema externo poco fiable |

### Tarjetas de prueba del simulador

| Tarjeta | Resultado |
|---|---|
| `4242 4242 4242 4242` | Aprobada |
| `4000 0000 0000 0002` | Rechazada (fondos insuficientes) |
| `4000 0000 0000 9995` | Timeout (no responde en 30 s) |
| `4000 0000 0000 0119` | Error 500 intermitente (prueba circuit breaker) |
| `4000 0000 0000 3220` | Aprobada, pero envía el webhook **dos veces** (prueba idempotencia) |

---

## 3. Mensajería en RabbitMQ

### Exchanges

| Exchange | Tipo | Uso |
|---|---|---|
| `bookstore.events` | topic | Eventos de dominio: algo **ya pasó** (`order.confirmed`, `payment.failed`) |
| `bookstore.commands` | direct | Órdenes a un servicio concreto: **haz esto** (`inventory.reserve`, `payment.charge`) |
| `bookstore.rpc` | direct | Request/reply con `replyTo` + `correlationId` (ej. calcular descuentos) |
| `bookstore.retry` | direct | Colas de espera con TTL para reintentos con backoff (5 s → 30 s → 2 min) |
| `bookstore.dlx` | direct | Dead Letter Exchange: cada cola manda sus rechazos con su propio nombre como routing key a su `<cola>.dlq` |
| `bookstore.delayed` | direct | Expiración de reservas de stock y de pedidos sin pagar |

### Reglas que siguen todos los consumidores

- **ACK manual**: solo se confirma cuando se procesó y se guardó.
- **Prefetch** configurado por servicio (ej. payments = 5).
- **Idempotencia (Inbox)**: cada mensaje tiene `messageId`; si ya se procesó, se ignora.
- **Outbox**: el servicio guarda el evento en su BD en la misma transacción que el cambio, y un relay lo publica; así nunca se pierde un evento.
- **Headers estándar**: `messageId`, `correlationId` (sigue el pedido de punta a punta), `causationId`, `timestamp`, `version`.
- **Contratos versionados** en `libs/contracts` (DTOs + validación), compartidos por todos.

---

## 4. Flujo principal: checkout (saga orquestada)

```
Cliente        orders            promotions     inventory        payments      gateway-sim    notifications
  │ POST /checkout │                   │             │                │               │               │
  │───────────────►│ RPC calcular desc.│             │                │               │               │
  │                │──────────────────►│             │                │               │               │
  │                │◄──── total final ─│             │                │               │               │
  │ 202 Accepted   │ pedido PENDING    │             │                │               │               │
  │◄───────────────│ cmd inventory.reserve ─────────►│ reserva 15 min │               │               │
  │                │◄──────────── evt stock.reserved │                │               │               │
  │                │ cmd payment.charge ─────────────────────────────►│ POST /charges │               │
  │                │                   │             │                │──────────────►│               │
  │                │                   │             │                │◄── webhook ───│ (firmado HMAC)│
  │                │◄──────────────────────────────── evt payment.succeeded           │               │
  │                │ cmd inventory.commit ──────────►│ descuenta stock│               │               │
  │                │ evt order.confirmed ─────────────────────────────────────────────────────────────►│
  │◄═══════════════════════════════ push WebSocket: "Tu pedido fue confirmado" ═══════════════════════│
```

### Caminos de fallo (lo más importante del proyecto)

| Situación | Qué hace el sistema |
|---|---|
| Sin stock | `stock.failed` → pedido `REJECTED` → push "sin stock" |
| Pago rechazado | `payment.failed` → libera reserva → pedido `PAYMENT_FAILED` → push "intenta con otra tarjeta" (puede reintentar mientras la reserva siga viva) |
| Pasarela no responde | Reintentos con backoff → circuit breaker se abre → pedido queda `PAYMENT_PENDING` → job de conciliación consulta el estado más tarde |
| Webhook duplicado | Inbox detecta el `eventId` repetido → se ignora, **no se cobra dos veces** |
| Cliente no paga en 15 min | Mensaje retrasado expira la reserva → stock vuelve → pedido `EXPIRED` |
| Un consumidor falla siempre | Tras 3 reintentos → DLQ → alerta + endpoint admin para reprocesar |
| Cancelación tras pagar | `order.cancelled` → `payment.refund` → `inventory.restock` → push |

### Estados del pedido

```
PENDING → STOCK_RESERVED → PAYMENT_PENDING → CONFIRMED → SHIPPED → DELIVERED
   │            │                 │              │
   ▼            ▼                 ▼              ▼
REJECTED     EXPIRED        PAYMENT_FAILED   CANCELLED → REFUNDED
```

---

## 5. Seguridad

- **Autenticación**: JWT RS256 de vida corta (15 min) + refresh token rotativo guardado con hash; logout revoca.
- **Contraseñas**: argon2id; bloqueo temporal tras 5 intentos fallidos.
- **Autorización**: RBAC con guards y decoradores (`@Roles('ADMIN')`); el cliente solo ve sus pedidos.
- **Gateway**: Helmet, CORS restringido, rate limit por IP y por usuario, `ValidationPipe` con whitelist.
- **Pagos**: nunca se guarda el número de tarjeta (tokenización simulada, estilo PCI-DSS); webhooks verificados con firma HMAC y marca de tiempo (contra replay).
- **RabbitMQ**: un usuario por servicio con permisos solo sobre sus colas, vhost propio, sin `guest`.
- **Secretos**: `.env` fuera de git, `.env.example` documentado, validación al arrancar (Joi/Zod).
- **Auditoría**: eventos sensibles (login, cambios de precio, reembolsos) en un log de auditoría.

---

## 6. Promociones

- Cupón de código (`BIENVENIDO10`) con usos totales y por cliente.
- Descuento por categoría ("20% en ciencia ficción") con fecha de inicio y fin.
- 3x2 o 2x1 en libros seleccionados.
- Envío gratis desde cierto monto.
- Reglas de combinación (qué promociones se acumulan y cuáles no).
- El uso del cupón se **reserva** en el checkout y solo se **consume** con `order.confirmed`; si el pago falla, se libera.

---

## 7. Notificaciones push

- **WebSocket (Socket.IO)** en el gateway: cada usuario se une a su sala `user:{id}`.
- notifications consume eventos y publica en `bookstore.events` → `push.user`; el gateway reenvía al socket.
- Con varias instancias del gateway, el adapter de Redis reparte los mensajes.
- **Email** con Mailpit (bandeja de prueba en `localhost:8025`).
- Al admin le llegan alertas de stock bajo y de mensajes en la DLQ.

---

## 8. Stack e infraestructura

| Pieza | Herramienta |
|---|---|
| Framework | NestJS 11 (monorepo `apps/` + `libs/`) |
| Mensajería | RabbitMQ 4 + `@golevelup/nestjs-rabbitmq` |
| Base de datos | PostgreSQL 17 (una por servicio) + Drizzle ORM (migraciones SQL versionadas) |
| Caché | Redis 7 |
| Email | Mailpit |
| Docs API | Swagger / OpenAPI (fase 7; mientras tanto, `scripts/smoke-*.sh` documenta y prueba cada flujo) |
| Observabilidad | Pino (logs JSON), OpenTelemetry → Jaeger, Prometheus + Grafana |
| Tests | Jest (unit), Supertest + Testcontainers (e2e) |
| Orquestación local | Docker Compose |

### Estructura del monorepo

```
estudio-colas-rabbitmq-nestjs/
├── apps/
│   ├── api-gateway/
│   ├── auth/
│   ├── catalog/
│   ├── inventory/
│   ├── orders/
│   ├── promotions/
│   ├── payments/
│   ├── notifications/
│   └── payment-gateway-simulator/
├── libs/
│   ├── contracts/      # eventos, comandos y DTOs versionados
│   ├── messaging/      # outbox, inbox, retry, headers, correlationId
│   ├── auth/           # guards, decoradores, estrategia JWT
│   └── common/         # logger, config, filtros de error, health checks
├── infra/
│   ├── rabbitmq/       # definitions.json (exchanges, colas, usuarios)
│   ├── postgres/       # init de bases por servicio
│   └── grafana/
├── docs/
├── docker-compose.yml
└── .env.example
```

---

## 9. Plan por fases

| Fase | Entregable | Se puede ver funcionando |
|---|---|---|
| **0. Fundaciones** | Monorepo, docker-compose (RabbitMQ, Postgres, Redis, Mailpit), libs base | Panel RabbitMQ en `:15672` |
| **1. Identidad** | auth + api-gateway con JWT y roles | `scripts/smoke-auth.sh`: registro, login, roles, rotación de tokens, rate limit |
| **2. Catálogo e inventario** | CRUD de libros, stock por bodega, kardex, eventos `book.*` y `stock.low` | `scripts/smoke-catalog.sh`: evento → inventario, concurrencia, duplicados, desorden, DLQ |
| **3. Pedido feliz** | Carrito, checkout, saga, payments + simulador | `scripts/smoke-checkout.sh`: compra aprobada, pago rechazado con compensación, sin stock, webhook duplicado |
| **4. Fallos de pago** | Reintentos, DLQ, circuit breaker, idempotencia, expiración, reembolsos | Probar cada tarjeta de fallo y ver las colas |
| **5. Promociones** | Cupones y reglas, RPC desde orders | Checkout con descuento |
| **6. Push y email** | WebSocket + Mailpit + alertas admin | Notificación en vivo en el navegador |
| **7. Producción** | Outbox completo, tracing, métricas, tests e2e, hardening | Traza de un pedido en Jaeger |

---

## 10. Decisiones de la fase 2

- **El evento lleva el estado completo** (`book.created/updated/deactivated/reactivated`): inventory guarda su propia copia del libro sin llamar nunca a catalog. Si catalog se cae, inventory sigue funcionando.
- **Versión en cada evento**: los mensajes pueden llegar desordenados (varios en vuelo a la vez, reintentos). inventory solo aplica una foto si su versión es mayor que la guardada.
- **Inbox**: el `messageId` se guarda en `processed_messages` en la misma transacción que el cambio. Si RabbitMQ entrega el mismo mensaje dos veces, la segunda no hace nada.
- **Cola quorum con límite de entregas**: un error pasajero se reintenta (requeue); un mensaje que falla 5 veces va a la DLQ. Uno inválido va directo a la DLQ. La espera progresiva (backoff) llega en la fase 4.
- **Stock sin carreras**: el movimiento bloquea la fila del libro (`SELECT … FOR UPDATE`) y descuenta con un `UPDATE` condicional (`on_hand + delta >= reserved`). Los `CHECK` de la tabla son la última defensa.
- **Kardex de solo inserción**: un trigger impide editar o borrar movimientos; un error se corrige con un ajuste.
- **Composición en el gateway**: `GET /books` pide los libros a catalog y la disponibilidad a inventory. Si inventory no responde en 1,5 s, los libros salen con `availability: null` en lugar de fallar.
- **Confianza interna**: los servicios vuelven a comprobar el rol del `actor` que manda el gateway, pero no pueden verificar que el gateway sea quien lo envía: cualquier servicio con acceso a RabbitMQ podría hacerse pasar por él. Se acepta en este proyecto de estudio; en producción se firmaría el actor (por ejemplo, reenviando el JWT).
- **Pendiente**: la tabla inbox crece sin límite (hará falta limpiarla por antigüedad) y la búsqueda usa `ILIKE` sin índice de trigramas, suficiente para un catálogo pequeño.

---

## 11. Decisiones de la fase 3

- **Saga orquestada por orders**: orders guarda el estado del pedido y decide el siguiente paso según la respuesta que llega (`stock.reserved` → cobrar; `payment.failed` → liberar la reserva). Inventory y payments no se conocen entre sí: solo responden a comandos.
- **Comandos y eventos separados**: los comandos (`inventory.reserve`, `payment.charge`…) van por `bookstore.commands` a un único destinatario; las respuestas y anuncios (`stock.reserved`, `order.confirmed`…) van por `bookstore.events` a quien quiera escucharlos.
- **Checkout asíncrono**: `POST /orders/checkout` responde 202 con el pedido `PENDING` en milisegundos; reservar, cobrar y confirmar ocurre por colas. El cliente consulta el pedido (en la fase 6 recibirá un push).
- **Reserva todo o nada**: si falta un solo libro, no se aparta ninguno. Un pedido puede tomar unidades de varias bodegas (empieza por la que tiene más). Los libros se bloquean siempre en el mismo orden (por id) para evitar deadlocks entre dos compras simultáneas.
- **Reserva → venta**: reservar sube `reserved`; confirmar descuenta `on_hand` y `reserved` y deja un movimiento `SALE` en el kardex; liberar solo baja `reserved`.
- **"Cambiar estado y luego publicar"**: si RabbitMQ falla justo después de cambiar el estado, el mensaje se reintenta, la transición responde "ya estaba ahí" y el comando se vuelve a enviar. Por eso todos los que reciben comandos son idempotentes (inventory por `orderId` y estado de la reserva, payments por `orderId`). En orders no hace falta inbox: el estado del pedido ya dice qué se hizo. El patrón Outbox (fase 7) cerrará el hueco que queda: un fallo entre crear el pedido y enviar `inventory.reserve` lo deja en `PENDING`.
- **Payments independiente**: no sabe qué es un libro. Recibe "cobra X por el pedido Y", llama a la pasarela por HTTP y espera el resultado por webhook, como con Stripe o Wompi. Si la pasarela no responde o da 5xx, el comando vuelve a la cola (hasta 5 entregas, luego DLQ); un 4xx (token inválido) es definitivo. Reintentos con espera, timeout, circuit breaker y reembolsos llegan en la fase 4.
- **Fan-out del catálogo**: orders guarda su propia copia de los libros desde los mismos eventos `book.*` que usa inventory, en otra cola (`orders.catalog-books`). Basta la versión para ser idempotente.
- **Carrito en Postgres** en lugar de Redis: sobrevive a reinicios, no necesita otro permiso y el checkout lo copia al pedido en la misma transacción.
- **Pendiente**: las reservas vencen a los 15 min, pero todavía nadie las libera al vencer (fase 4, con un mensaje retrasado). Un pago aprobado que llega para un pedido ya cerrado solo se registra; el reembolso automático es de la fase 4.
