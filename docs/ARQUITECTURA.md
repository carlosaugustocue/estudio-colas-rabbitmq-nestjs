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
| `4000 0000 0000 0119` | Error 500 las 2 primeras veces y luego aprobada (prueba reintentos con espera) |
| `4000 0000 0000 3220` | Aprobada, pero envía el webhook **dos veces** (prueba idempotencia) |
| `4000 0000 0000 0077` | Aprobada, pero el webhook **se pierde** (prueba conciliación) |
| `4000 0000 0000 5126` | Aprobada, pero la **devolución** falla (prueba revisión manual) |

Con Wompi o Stripe en modo sandbox se usan sus propias tarjetas de prueba (ver la documentación de cada uno).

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
| Pasarela no responde | Reintentos con espera (1 s, 5 s, 30 s) y circuit breaker → si se agotan, `payment.failed (gateway_unavailable)`; si vence antes el plazo, el pedido pasa a `EXPIRED` |
| Webhook perdido | El job de conciliación pregunta a la pasarela por los pagos que llevan rato esperando |
| Pago aprobado tarde (pedido ya cerrado) | orders lo detecta y envía `payment.refund`: el dinero se devuelve solo |
| Webhook duplicado | Inbox detecta el `eventId` repetido → se ignora, **no se cobra dos veces** |
| Cliente no paga en 15 min | Mensaje retrasado expira la reserva → stock vuelve → pedido `EXPIRED` |
| Un consumidor falla siempre | Tras 3 reintentos con espera → DLQ → el admin la ve en `GET /api/admin/dead-letters` y la reenvía |
| Cancelación tras pagar | `payment.refund` + `inventory.restock` → `order.cancelled`; si la devolución falla, queda anotada en el historial para revisión manual |

### Estados del pedido

```
PENDING → STOCK_RESERVED → PAYMENT_PENDING → CONFIRMED → PREPARING → SHIPPED → DELIVERED (despacho: fase 8)
   │            │                 │              │
   ▼            ▼                 ▼              ▼
REJECTED   EXPIRED / CANCELLED  PAYMENT_FAILED  CANCELLED (con devolución)
           (sin pagar)          EXPIRED / CANCELLED
```

La devolución del dinero no es un estado del pedido: queda en el historial
("Dinero devuelto al cliente" o "La devolución falló…") y en el pago
(`REFUNDED` / `REFUND_FAILED`).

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
- Envío gratis desde cierto monto: regla `FREE_SHIPPING` (fase 8, sección 22).
- Reglas de combinación (qué promociones se acumulan y cuáles no).
- El uso del cupón se **reserva** en el checkout y solo se **consume** con `order.confirmed`; si el pago falla, se libera.

Detalles de la implementación en [§13](#13-decisiones-de-la-fase-5).

---

## 7. Notificaciones push

- **notifications** escucha eventos que ya existían (`user.registered`, `order.*`, `stock.low`, `payment.refund-failed`) sin que los demás servicios cambien: coreografía.
- Por cada evento guarda un aviso en la bandeja del destinatario (un usuario o un rol), lo anuncia con `notification.created` y, si corresponde, envía un correo (`@nestjs/mail` por SMTP; Mailpit en desarrollo).
- **WebSocket** (`ws`, `/api/ws`) en el gateway. Cada instancia del gateway tiene su propia cola exclusiva enlazada a `notification.created` (fan-out) y entrega solo a las conexiones que tiene abiertas.
- Al admin (y a bodega) le llegan alertas de stock bajo; al admin, las devoluciones que la pasarela no pudo hacer.

Detalles en [§14](#14-decisiones-de-la-fase-6).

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
| **4. Fallos de pago** | Pasarelas reales (Wompi, Stripe) con Strategy/Adapter, reintentos con espera, circuit breaker, conciliación, expiración, cancelación y reembolsos, DLQ administrable | `scripts/smoke-failures.sh`: cada tarjeta de fallo, plazo vencido, cancelación con devolución, DLQ |
| **5. Promociones** | Promociones automáticas y cupones, combinación, límites de uso, RPC desde orders y coreografía con `order.*` | `scripts/smoke-promotions.sh`: descuentos acumulados, 3x2, cobro con descuento, límites, devolución de usos |
| **6. Push y email** | Servicio notifications, WebSocket en el gateway, correo SMTP, bandeja con leídos por usuario, alertas de operación | `scripts/smoke-notifications.sh`: push en vivo, correos, alertas por rol, reintento con Mailpit caído |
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
- ~~**Confianza interna**: cualquier servicio con acceso a RabbitMQ podía mandar un `actor` falso~~: resuelto con la identidad firmada de la fase 7 (sección 17).
- **Pendiente**: la tabla inbox crece sin límite (hará falta limpiarla por antigüedad) y la búsqueda usa `ILIKE` sin índice de trigramas, suficiente para un catálogo pequeño.

---

## 11. Decisiones de la fase 3

- **Saga orquestada por orders**: orders guarda el estado del pedido y decide el siguiente paso según la respuesta que llega (`stock.reserved` → cobrar; `payment.failed` → liberar la reserva). Inventory y payments no se conocen entre sí: solo responden a comandos.
- **Comandos y eventos separados**: los comandos (`inventory.reserve`, `payment.charge`…) van por `bookstore.commands` a un único destinatario; las respuestas y anuncios (`stock.reserved`, `order.confirmed`…) van por `bookstore.events` a quien quiera escucharlos.
- **Checkout asíncrono**: `POST /orders/checkout` responde 202 con el pedido `PENDING` en milisegundos; reservar, cobrar y confirmar ocurre por colas. El cliente consulta el pedido o recibe cada cambio por push (fase 6).
- **Reserva todo o nada**: si falta un solo libro, no se aparta ninguno. Un pedido puede tomar unidades de varias bodegas (empieza por la que tiene más). Los libros se bloquean siempre en el mismo orden (por id) para evitar deadlocks entre dos compras simultáneas.
- **Reserva → venta**: reservar sube `reserved`; confirmar descuenta `on_hand` y `reserved` y deja un movimiento `SALE` en el kardex; liberar solo baja `reserved`.
- **"Cambiar estado y luego publicar"**: si RabbitMQ falla justo después de cambiar el estado, el mensaje se reintenta, la transición responde "ya estaba ahí" y el comando se vuelve a enviar. Por eso todos los que reciben comandos son idempotentes (inventory por `orderId` y estado de la reserva, payments por `orderId`). En orders no hace falta inbox: el estado del pedido ya dice qué se hizo. Ese hueco (un fallo entre crear el pedido y enviar `inventory.reserve` lo dejaba en `PENDING`) lo cerró el Outbox de la fase 7: ver sección 16.
- **Payments independiente**: no sabe qué es un libro. Recibe "cobra X por el pedido Y", llama a la pasarela por HTTP y espera el resultado por webhook, como con Stripe o Wompi. Si la pasarela no responde o da 5xx, el comando vuelve a la cola (hasta 5 entregas, luego DLQ); un 4xx (token inválido) es definitivo. Reintentos con espera, timeout, circuit breaker y reembolsos llegan en la fase 4.
- **Fan-out del catálogo**: orders guarda su propia copia de los libros desde los mismos eventos `book.*` que usa inventory, en otra cola (`orders.catalog-books`). Basta la versión para ser idempotente.
- **Carrito en Postgres** en lugar de Redis: sobrevive a reinicios, no necesita otro permiso y el checkout lo copia al pedido en la misma transacción.
- **Pendiente**: las reservas vencen a los 15 min, pero todavía nadie las libera al vencer (fase 4, con un mensaje retrasado). Un pago aprobado que llega para un pedido ya cerrado solo se registra; el reembolso automático es de la fase 4.

---

## 12. Decisiones de la fase 4

### Pasarelas reales: Strategy + Adapter

- `payments` define su propio contrato, `PaymentProvider` (cobrar, consultar un cobro, devolver, consultar una devolución, leer un webhook, configuración para el navegador). El dominio solo conoce ese contrato.
- Cada pasarela es un **Adapter** que traduce su API a ese contrato: `SimulatorProvider`, `WompiProvider` y `StripeProvider` (en `apps/payments/src/infrastructure/providers/`).
- El **Strategy** se elige con `PAYMENT_PROVIDER` (la que se usa en los cobros nuevos). `PAYMENT_PROVIDERS_ENABLED` deja otras activas: cada pago guarda con qué pasarela se hizo, así que sus devoluciones, consultas y webhooks siguen yendo a la misma aunque se cambie la principal.
- Cada pasarela tiene su ruta de webhooks (`POST /webhooks/simulator|wompi|stripe`) y su forma de firmar: HMAC con marca de tiempo (simulador y Stripe, que admite varias firmas `v1` durante la rotación de la clave) y checksum SHA-256 de las propiedades del evento (Wompi).
- **Configuración**: si una pasarela está activa, sus llaves son obligatorias o el servicio no arranca. En producción se prohíbe el simulador y cualquier llave o URL de sandbox.
- **Wompi**: la referencia del cobro es el id del pago (una referencia repetida responde 422 y se trata como "ya en curso"); exige que el cliente acepte los términos (`acceptance_token`), que el gateway le muestra en `GET /api/payments/config`. Como devolución solo se implementa la anulación (void) del cobro; si Wompi no la permite, la devolución queda `REFUND_FAILED` para revisión manual. Wompi no permite buscar por referencia, así que si el cobro se pierde antes de recibir su id, la conciliación no puede preguntar por él. El checksum de ejemplo de su documentación no coincide con su propia cadena: los tests usan el valor calculado.
- **Stripe**: no abre cuentas de comercio en Colombia sin una empresa en otro país. Se incluye para aprender el patrón; sirve en modo test.

### Reintentos con espera y circuit breaker

- Un error en un consumidor ya no reintenta al instante: el mensaje se copia a `<cola>.retry.1s`, `.5s` o `.30s` (colas sin consumidor con TTL que lo devuelven a la cola original al vencer) y se confirma el original. Tras 3 reintentos va a la DLQ. Un mensaje inválido va directo a la DLQ.
- Las llamadas HTTP a cada pasarela pasan por `@nestjs/resilience`: timeout de 10 s y un circuit breaker por pasarela (se abre con 50 % de fallos en las últimas 10 llamadas y prueba de nuevo a los 30 s). Mientras está abierto, los cobros ni siquiera salen: esperan en las colas de reintento.
- En el último intento, si la pasarela sigue caída, el pago se marca `FAILED (gateway_unavailable)` y la saga compensa como con un rechazo.

### Plazos y mensajes retrasados

- Al crear un pedido, orders programa su plazo de pago (`ORDERS_PAYMENT_TIMEOUT_SECONDS`, 15 min por defecto) publicando un mensaje con `expiration` en `orders.payment-deadline-timers`, una cola sin consumidor. Al vencer, RabbitMQ lo pasa a `orders.payment-deadlines` y orders, si el pedido sigue sin pagar, lo marca `EXPIRED` y libera la reserva.
- No hace falta el plugin de mensajes retrasados: todos los mensajes de esa cola tienen el mismo plazo, así que vencen en orden.

### Conciliación, devoluciones y locks

- **Conciliación** cada 30 s: payments pregunta a la pasarela por los pagos o devoluciones que llevan más de `PAYMENTS_RECONCILE_AFTER_SECONDS` esperando un webhook. Rescata los webhooks perdidos.
- **Cancelar** (`POST /api/orders/:id/cancel`): sin pagar, libera la reserva; ya pagado, envía `payment.refund` e `inventory.restock` (las unidades vuelven a la misma bodega con un movimiento `RETURN` en el kardex). Cancelar dos veces responde lo mismo y no repite nada.
- **Pagos y reservas tardíos**: si un cobro aprobado o una reserva llegan para un pedido ya cerrado, orders devuelve el dinero o libera las unidades.
- **Una sola instancia**: los jobs programados (conciliación y limpieza de la tabla inbox, que ya no crece sin límite) usan `@nestjs/locks` con un lock en Postgres, para que con varias instancias de un servicio solo uno los ejecute a la vez.

### DLQ administrable

- Cada servicio con consumidores atiende el RPC `<servicio>.dead-letters` (solo él puede leer sus colas). El gateway expone `GET /api/admin/dead-letters` (cuántos mensajes hay en cada DLQ de inventory, orders, promotions, payments y notifications) y `POST /api/admin/dead-letters/:servicio/replay` (devuelve hasta 100 mensajes a su cola original), solo para ADMIN.

### Lo que aprendió la prueba real

- El primer arranque contra Postgres falló: un índice parcial sobre un valor de enum recién añadido no se puede crear en la misma transacción, y el cast `enum::text` no es inmutable. Se cambió por un índice compuesto `(status, updated_at)`. Los tests unitarios no lo habrían detectado.

### Pendiente

- La conciliación no puede rescatar un cobro de Wompi cuyo id nunca se recibió (Wompi no busca por referencia); queda en `PROCESSING` y lo resuelve el webhook o una revisión manual.
- La devolución parcial no existe: siempre se devuelve el pago completo.

---

## 13. Decisiones de la fase 5

### Dos patrones a la vez: RPC para calcular, coreografía para el ciclo de vida

- **RPC (orders → promotions)**: el carrito y el checkout necesitan la respuesta al momento, así que orders pregunta por `promotions.quote` (ver el carrito) y `promotions.reserve` (comprar). Timeout de 3 s.
- **Coreografía (orders → eventos → promotions)**: lo que pasa después no necesita respuesta. promotions escucha `order.confirmed` (el uso apartado se consume), `order.rejected`, `order.payment-failed` y `order.expired` (se devuelve) y `order.cancelled` (se devuelve aunque ya estuviera consumido, porque hubo devolución). orders no sabe que promotions escucha: no hay comandos nuevos en la saga.
- Cada transición de un uso es condicional (solo desde ciertos estados), así que repetir un evento no cambia nada. En particular, un `order.confirmed` que llegue tarde no vuelve a consumir un uso ya devuelto.

### Lo que se ve es lo que se cobra

- En el checkout, orders genera el id del pedido, pide a promotions que calcule y aparte los usos **para ese id**, y luego crea el pedido en una transacción que comprueba que el carrito siga siendo el mismo que se cotizó. Si cambió, no se crea el pedido y se envía `promotions.release`.
- Si promotions no responde, el checkout responde 503: se prefirió no vender antes que cobrar un total distinto del que el cliente vio. El carrito sí se muestra a precio lleno, marcado con `pricingAvailable: false`.
- Si orders cae entre apartar y crear el pedido, ningún evento llegará. Un job (cada 5 min, en una sola instancia) libera los usos apartados hace más de `PROMOTIONS_RESERVATION_TTL_SECONDS` (1 h por defecto, más que el plazo de pago de 15 min).

### El motor de precios

- Funciones puras (`apps/promotions/src/domain/pricing.ts`), sin base de datos: se prueban todas las reglas en aislamiento.
- Combinación: cada promoción no acumulable se evalúa sola; las acumulables se aplican juntas, una tras otra sobre lo que dejó la anterior (por unidad → porcentaje → monto fijo). Gana la opción que más descuenta. Si el cupón del cliente pierde contra una automática mejor, se le dice (`NOT_BEST`).
- Todo en centavos enteros. Los descuentos se reparten entre las líneas en proporción, y lo que sobra al redondear va a las de mayor fracción.
- Un pedido nunca baja de `MIN_PAYABLE_CENTS` (1.000 COP): las pasarelas no cobran montos simbólicos.

### Límites de uso

- Un uso cuenta mientras esté `RESERVED` o `CONSUMED`. Al apartar, promotions bloquea las filas de las promociones (`SELECT … FOR UPDATE`, en orden por id para evitar deadlocks) y vuelve a contar dentro de la transacción. Si otro pedido se llevó el último uso, recalcula sin esa promoción; si era el cupón del cliente, la compra se detiene con su mensaje.
- Pedir dos veces la reserva del mismo pedido no aparta otro uso (índice único promoción + pedido).

### Categorías

- promotions guarda su propia copia de las categorías de cada libro desde los eventos `book.*` (tercera cola enlazada a los mismos eventos, con inventory y orders). orders no necesita saber de categorías.

### Pendiente

- Los libros creados antes de que existiera promotions no están en su copia hasta que catalog los vuelva a publicar (al editarlos). Haría falta un mecanismo para reenviar el catálogo completo.
- Envío gratis: regla `FREE_SHIPPING` (fase 8, sección 22).

---

## 14. Decisiones de la fase 6

### Una cola por instancia para el push

Las colas de los servicios son **colas de trabajo**: si hay dos instancias de notifications, se reparten los mensajes. El push necesita lo contrario: cada gateway tiene sus propias conexiones, así que **todos** deben recibir cada aviso. Por eso cada gateway declara al arrancar una cola con nombre único (`gateway.push.<uuid>`), exclusiva y que se borra al desconectar, enlazada a `notification.created`. Con eso no hace falta Redis ni un adaptador de Socket.IO para escalar el WebSocket.

El push es de mejor esfuerzo: sin reintentos ni DLQ, y con TTL de 60 s (un aviso que tarda más ya no es "en vivo"). Lo que no se ve en vivo queda en la bandeja.

### Entregar por varios canales sin duplicar

- Un aviso por evento de origen (índice único por `messageId`): si RabbitMQ entrega el evento dos veces, no hay dos avisos.
- Cada canal queda anotado: `pushed_at` y `email_status` (`PENDING`, `SENT`, `FAILED`, `SKIPPED`). Si algo falla, el reintento de la cola solo repite lo que faltó.
- Error de correo **transitorio** (servidor caído, timeout): se lanza el error y la cola reintenta (1 s, 5 s, 30 s, luego DLQ). `@nestjs/mail` va con `retry: false` para no bloquear al consumidor esperando.
- Error **permanente** (por ejemplo 550, buzón inexistente): queda `FAILED` con el motivo y el mensaje se da por procesado; reintentar no lo arregla.
- La clave de idempotencia del correo es el id del aviso: un reenvío lleva el mismo `Message-ID`, y los clientes de correo descartan el duplicado.

### Leído por usuario

Un aviso para un rol (stock bajo) lo ve cada admin y cada bodeguero; que uno lo lea no lo marca para los demás. Por eso "leído" vive en una tabla aparte (`notification_reads`), no en el aviso.

### El email del cliente viaja en el evento

`order.*` ahora incluye `customerEmail` (campo opcional, así los consumidores y eventos anteriores siguen siendo válidos). notifications no consulta a auth ni guarda una copia de los usuarios.

### Lo que aprendió la prueba real

Los guards globales del gateway (JWT, roles, límite de peticiones) se aplicaban también a los mensajes del WebSocket y fallaban buscando cabeceras HTTP. Ahora solo actúan en HTTP; el WebSocket se autentica con su propio mensaje `auth`.

### Pendiente

- Los avisos no caducan: falta una limpieza periódica (por ejemplo, borrar los leídos de más de 90 días).
- Las preferencias (qué avisos quiere recibir cada usuario por correo) no existen todavía.
- ~~Si RabbitMQ pierde el anuncio de un aviso, solo se ve en la bandeja~~: resuelto con el Outbox de la fase 7 (sección 16).

## 15. Contenedores y despliegue en Railway (adelanto de la fase 7)

- **Una imagen para los 9 servicios.** El `Dockerfile` de la raíz compila todas las
  apps y la variable `APP` elige cuál arranca. Se construye una vez y la misma imagen
  sirve en local, en CI y en Railway; corre como usuario `node`, sin secretos dentro
  (`.dockerignore` excluye `.env` y `secrets/`).
- **Infraestructura que se configura sola.** Railway no puede montar archivos ni
  maneja bien contenedores de un solo uso, así que el script de Postgres va dentro de
  su imagen y RabbitMQ corre `init.sh` al arrancar (es idempotente). Si la
  configuración de RabbitMQ falla, el broker se detiene: un despliegue fallido y
  visible en lugar de servicios que no pueden conectarse.
- **Dónde escucha cada servicio.** En local, los servicios internos siguen en
  `127.0.0.1`; en contenedores, `HTTP_HOST=::` los abre a la red privada (IPv4 e IPv6,
  como pide la red interna de Railway). Nada de eso tiene dominio público.
- **El gateway detrás de un proxy.** Railway antepone dos saltos y reescribe la
  cabecera que mande el cliente: `X-Forwarded-For: <cliente>, <borde de Railway>`.
  Con `TRUST_PROXY_HOPS=2` la IP del cliente sale de ahí. Con 1 (el valor inicial,
  corregido en la fase 7) la clave del límite era la IP del borde de Railway:
  clientes distintos compartían cuenta y una sola persona podía bloquear el login
  de todos los que entraban por el mismo borde.
- **Llaves en variables.** Las plataformas sin archivos reciben la llave PEM en
  `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY`; en desarrollo siguen los archivos. Se exige
  exactamente una de las dos formas.
- **Secretos con dueño.** En Railway cada secreto se define en un solo servicio (las
  contraseñas de las bases en `postgres`, las de RabbitMQ en `rabbitmq`) y los demás
  lo leen por referencia. Rotar uno es cambiarlo en un sitio.
- **Simulador en una demo pública.** `NODE_ENV=production` sigue prohibiendo el
  simulador salvo con `PAYMENTS_ALLOW_SIMULATOR_IN_PRODUCTION=true`, un permiso
  explícito y visible en la configuración, nunca un valor por defecto.

## 16. Fase 7: Outbox transaccional

**El problema.** Hasta la fase 6 cada servicio guardaba en su base y *después* publicaba en RabbitMQ. Si el proceso moría o RabbitMQ fallaba entre las dos cosas, el cambio quedaba hecho pero nadie se enteraba: un pedido sin reserva de stock, un pago cobrado sin `payment.succeeded`, un libro que inventory no conocía.

**La solución.** Con [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox.md) el evento se escribe en una tabla de la base del servicio (`nest_outbox.messages`) **en la misma transacción** que el cambio. O se guardan los dos, o ninguno. Un *relay* dentro del mismo servicio lee esa tabla y entrega a RabbitMQ:

```
 caso de uso ──► unitOfWork.run(() => {          relay (cada 1 s, o al instante tras el commit)
                   repo.guardar(cambio)              │  reclama un lote con lease (SKIP LOCKED)
                   outbox.add(evento) ───────────────┤  amqp.publish(...) con confirmación del broker
                 })  ── COMMIT ──                    │  ✔ lo marca enviado   ✘ reintenta 1 s → 5 min
                                                     ▼  (20 intentos → nest_outbox.dead_letters)
                                                 RabbitMQ
```

**Piezas** (en las librerías compartidas):

| Pieza | Dónde | Qué hace |
|---|---|---|
| `TransactionContext` / `UnitOfWork` | `libs/common` | Transacción "ambiental" con AsyncLocalStorage. Los repositorios leen `transactions.db` y participan solos; un `run()` anidado se une al de fuera y los `db.transaction()` internos pasan a ser savepoints. `afterCommit()` corre solo si la transacción confirma. |
| `OutboxPublisher` | `libs/messaging` | Misma firma que `EventPublisher.publish` (y `publishDelayed` para temporizadores). Exige estar dentro de `unitOfWork.run()`: fuera, lanza error en vez de guardar un evento suelto. Tras el commit despierta al relay. |
| `RabbitOutboxTransport` | `libs/messaging` | Lo que usa el relay. Publica con el `messageId` original (los consumidores ya deduplican por él) y en canal de confirmación: solo da el mensaje por enviado cuando RabbitMQ lo aceptó. Un mensaje mal formado va directo a `dead_letters`, sin reintentos. |
| `OutboxMessagingModule.forService()` | `libs/messaging` | Registra el outbox con `PostgresOutboxStore` sobre la base del servicio. Migra el esquema `nest_outbox` al arrancar (con advisory lock: varias instancias migran una vez). |

**Garantías.**
- *Al menos una vez*: si RabbitMQ aceptó el mensaje pero el relay murió antes de anotarlo, sale otra vez con el **mismo** `messageId` y el consumidor descarta el duplicado (inbox de inventory, estados de la saga, idempotencia de payments).
- *Orden por clave*: los mensajes con la misma `key` salen de uno en uno y en orden. Se usa el id del pedido en la saga, inventory y payments; el id del libro en catalog; el id del usuario en auth.
- *Varias instancias*: el relay reclama lotes con un *lease*, así dos réplicas del mismo servicio no envían el mismo mensaje a la vez.

**Qué va en cada unidad de trabajo.**
- catalog: crear, editar o (des)activar un libro + sus `book.*`.
- auth: registrar un usuario + `user.registered`; cambiar un rol + `user.role-changed`. El hash de la contraseña (lento) se calcula antes de abrir la transacción.
- inventory: cada comando de la saga = registro en el inbox + cambio de stock + eventos (y alertas `stock.low`). Si algo falla, el inbox también se revierte y el mensaje se reintenta entero.
- orders: el checkout (pedido + `inventory.reserve` + plazo de pago + `order.placed`, o la devolución de cupones si no se creó), cada paso de la saga y la cancelación.
- payments: aplicar el resultado de un cobro o devolución + su evento. **La pasarela nunca se llama dentro de la transacción**: una llamada HTTP lenta no debe tener filas bloqueadas.
- notifications: guardar el aviso + su anuncio push. El correo queda fuera (servidor externo lento).
- promotions no publica eventos; el gateway y la diagnosis siguen publicando directo (no guardan nada).

**Qué no cambia.** Las respuestas RPC y los comandos de reintento/DLQ siguen yendo directo por RabbitMQ: no anuncian un cambio guardado.

**Cómo inspeccionarlo.** En la base de cada servicio: `select count(*) from nest_outbox.messages` (pendientes de enviar; normalmente 0) y `select * from nest_outbox.dead_letters` (los que se rindieron tras 20 intentos).

## 17. Fase 7: identidad firmada entre servicios

**El problema.** Cada RPC del gateway lleva `actor: { id, role }` y los servicios deciden con él ("solo ADMIN crea libros"). Pero cualquiera con credenciales de RabbitMQ puede publicar en `bookstore.rpc`: un servicio comprometido (por ejemplo orders) podía pedirle a catalog o a inventory cualquier cosa "como ADMIN".

**La solución: el token del usuario viaja con la petición.** El gateway reenvía el access token del usuario (el JWT RS256 que firma auth) en el header `x-actor-token`. Cada servicio lo verifica con la **llave pública** y exige que su usuario y su rol coincidan con el `actor` declarado:

```
cliente ──Bearer JWT──► gateway ──RPC { actor } + x-actor-token──► catalog
                         (verifica)                                  │ RpcIdentityInterceptor:
                                                                     │  firma RS256 de auth, iss, aud, exp
                                                                     │  token.sub == actor.id
                                                                     │  token.role == actor.role
                                                                     ▼  si no → FORBIDDEN (no llega al handler)
```

**Por qué el token del usuario y no una firma propia del gateway.** Solo auth tiene la llave privada. Ni el gateway ni ningún otro servicio pueden fabricar un token de ADMIN, así que comprometer el gateway tampoco basta. Y un servicio comprometido no puede copiar tokens ajenos: su usuario de RabbitMQ solo lee sus propias colas.

**Piezas.**

| Pieza | Dónde | Qué hace |
|---|---|---|
| `AccessTokenVerifier` | `libs/common` | El verificador RS256 que antes vivía en el gateway: algoritmo fijo, emisor, audiencia y vencimiento. Ahora también lo usan los servicios, con 30 s de tolerancia por relojes desfasados. |
| `RpcIdentityInterceptor` | `libs/messaging` | Interceptor global (`APP_INTERCEPTOR`) que registra `MessagingModule`, así que cubre los 34 handlers RPC sin tocarlos. Solo actúa en RPC (mensajes con `replyTo`) que declaran `actor` o `actorId`; las consultas públicas y los eventos pasan. Un `actor` mal formado nunca cuenta como "público". |
| `ActorTokenContext` + middleware | gateway | Guarda el token de la petición HTTP en AsyncLocalStorage; `RpcClient` lo añade a cada RPC sin que los controladores lo pasen a mano. |

**Configuración.** Todo servicio del bus necesita `JWT_PUBLIC_KEY` (contenido) o `JWT_PUBLIC_KEY_PATH` (archivo); sin ella no arranca. En local ya está en `.env` y los contenedores montan `secrets/jwt`. En Railway, `deploy.sh setup` la pone en los 8 servicios del bus. El token nunca se registra: el logger censura `x-actor-token`.

**Límites que se aceptan.**
- Un cambio de rol se aplica cuando vence el token (como mucho 15 minutos), igual que en el gateway.
- La firma cubre la identidad, no el contenido de la petición: quien tenga un token válido de un usuario podría pedir otras cosas en su nombre mientras no venza. Por eso importa que nadie más pueda leer las colas.
- Los comandos y eventos de la saga no llevan usuario: los emite un servicio por su cuenta. Su protección son los permisos de RabbitMQ por servicio y la idempotencia de quien los recibe.

**Cómo probarlo.** `./scripts/smoke-identity.sh` publica directamente en `bookstore.rpc` con las credenciales de orders. Sin token, con el token de una clienta o con una firma alterada, catalog responde FORBIDDEN. Con el token real del admin, la identidad pasa (y la petición vacía la frena la validación).

## 18. Fase 7: límite de peticiones en Redis

**El problema.** El límite (100 peticiones por minuto por IP; 5 en login y registro) se contaba en la memoria del proceso del gateway. Con dos instancias, cada una contaba por su lado: un atacante tenía el doble de intentos. Además, un reinicio o un despliegue borraba los bloqueos en curso.

**La solución.** `@nestjs/throttler` sigue decidiendo (qué ruta tiene qué límite, la respuesta 429 con `Retry-After`), pero la cuenta vive en Redis, compartida por todas las instancias. Es `RedisThrottlerStorage` (`apps/api-gateway/src/auth`), sobre la conexión `ioredis` que el gateway ya tenía.

- **Atómico**: cada golpe es un script Lua. Leer la cuenta, sumar y decidir el bloqueo ocurren sin que otra petición se cuele en medio, aunque lleguen a la vez a instancias distintas.
- **Mismo comportamiento que en memoria**: la ventana nace con el primer golpe y dura `ttl`; al pasar del límite se bloquea `blockDuration` (igual al `ttl` si no se indica) y la cuenta vuelve a cero cuando el bloqueo termina.
- **Redis no acumula basura**: todas las claves (`throttle:<clave>:<nombre>:hits|block`) caducan solas.
- **Por qué no un paquete**: `@nest-lab/throttler-storage-redis`, el habitual, declara compatibilidad solo hasta Nest 11. La interfaz es un único método y el script cabe en 20 líneas.

**Si Redis falla.** La petición pasa sin límite (como mucho un aviso por minuto en el log) en vez de caer toda la API. Cada consulta a Redis tiene un tope de 250 ms para no dejar peticiones colgadas. El riesgo de fuerza bruta sobre el login sigue cubierto por el bloqueo de cuentas de auth (5 fallos → 15 minutos).

**Pruebas.**
- `pnpm test:e2e` (contra el Redis de desarrollo): cuenta, bloquea, dos instancias comparten la cuenta y se empieza de cero al terminar el bloqueo.
- `./scripts/smoke-ratelimit.sh` (sistema en contenedores): gasta los 5 intentos de login, **reinicia el gateway** y comprueba que el sexto da 429.

## 19. Fase 7: documentación de la API (Swagger)

El gateway publica su contrato HTTP con `@nestjs/swagger`: **Swagger UI en `/api/docs`** y el documento OpenAPI en `/api/docs-json`. Es la base de la interfaz web de la fase 9 (se pueden generar clientes tipados desde el JSON).

- **Sin clases DTO.** Los cuerpos, parámetros y queries salen de los mismos esquemas Zod que validan cada petición (`@Body({ schema })`): Zod 4 implementa la extensión *Standard JSON Schema* y Nest la convierte sola. La documentación no puede desalinearse de la validación porque son el mismo objeto.
- **Autenticación.** El documento declara el esquema `bearer` (JWT) y lo exige por defecto. `@Public()` además marca la ruta con `security: [{}]` (no pide token), así que la documentación sigue a los guards sin anotaciones extra.
- **Grupos.** Una etiqueta por controlador (`autoTagControllers`).
- **CSP.** Swagger UI se sirve sin scripts en línea, desde el mismo origen, así que la política estricta de Helmet no se relaja.
- **Interruptor.** `API_DOCS_ENABLED` (por defecto `true`). La documentación también está en Railway: la API ya es pública y el contrato no contiene secretos. La ruta de diagnóstico no aparece en producción porque ahí no existe.

Lo que no documenta todavía: las formas de las respuestas (los handlers devuelven lo que responde cada servicio por RPC, sin esquema de salida en el gateway) y los mensajes del WebSocket `/api/ws`.

## 20. Fase 7: observabilidad (trazas y métricas)

**Qué se ve.** Con `docker compose --profile apps --profile observability up -d`:

| Herramienta | Dónde | Para qué |
|---|---|---|
| Jaeger | http://localhost:16686 | La traza de un pedido de punta a punta: HTTP, cada mensaje, cada relay del outbox, cada consulta SQL y la llamada a la pasarela |
| Grafana | http://localhost:3100 | Tablero "Librería · colas, mensajes y API" (se abre solo, sin iniciar sesión) |
| Prometheus | http://localhost:9090 | Las métricas en bruto y sus consultas |

**Cómo.** OpenTelemetry estándar (Nest 12 no tiene paquete propio; su instrumentación de `@nestjs/core` no soporta la 12, así que no se usa). `telemetry/instrumentation.mjs` se carga **antes** que Nest (`node --import`, en el `CMD` del Dockerfile) y registra el hook ESM que permite parchear los módulos. Instrumenta solo lo que el proyecto usa: http y express (lo que entra), undici (el `fetch` saliente: payments → pasarela y su webhook), amqplib (cada publish y consume), pg, ioredis, pino (añade `trace_id` a cada log) y métricas del proceso Node.

**Se activa solo si hay a dónde enviar.** `OTEL_EXPORTER_OTLP_ENDPOINT` (trazas) u `OTEL_METRICS_PORT` (métricas en `:9464/metrics`). Docker Compose las pone; en Railway no están, y el archivo no carga nada: ni hook ni SDK.

**El punto difícil: la traza a través del outbox.** amqplib propaga la traza en la cabecera `traceparent` de cada mensaje, pero con el outbox el evento se guarda dentro de la petición y lo publica *después* el relay, en otro contexto: la traza se cortaba en la base de datos. Ahora `OutboxPublisher` guarda el contexto W3C activo junto a la fila (cabecera `x-trace-context` del outbox) y `RabbitOutboxTransport` lo restaura al publicar, dentro de un span `outbox relay <routing key>` que además muestra cuánto esperó el mensaje en la tabla. Resultado comprobado: un checkout es **una sola traza** de 7 servicios (gateway → orders → promotions → inventory → payments → pasarela → webhook → orders → inventory/promotions/notifications), unos 190 spans en ~640 ms.

**Métricas propias** (`libs/messaging/src/telemetry`): `bookstore_messages_consumed_total{queue, outcome}` con `outcome` = `ok`, `retry`, `dead-letter`, `invalid` o `requeue`, y `bookstore_message_processing_duration` (histograma, segundos). RabbitMQ aporta las suyas con su plugin `rabbitmq_prometheus` (mensajes y consumidores por cola, en `/metrics/detailed`).

**El tablero**, de lo urgente al detalle:
1. Indicadores: mensajes en DLQ (rojo desde 1), mensajes esperando consumidor, latencia p95 y errores 5xx del gateway.
2. Colas: mensajes procesados por servicio y resultado, colas con mensajes, tiempo del handler p95 por cola, consumidores por cola (si una cola de trabajo baja a 0, su servicio está caído).
3. HTTP: peticiones por código y latencia p95 por ruta.
4. Procesos: retraso del event loop, memoria y consultas SQL p95 por servicio.

**Límites conocidos.**
- Sin instrumentación de Nest, las trazas no muestran guards, pipes ni servicios internos: van de la petición HTTP al mensaje y a la consulta SQL.
- Al apagar un servicio se pueden perder las trazas de sus últimos segundos (no se escuchan señales para no interferir con el apagado de Nest).
- En Railway no hay Jaeger, Prometheus ni Grafana: serían 3 servicios más, con su costo. Para activarlo bastaría con un endpoint OTLP (por ejemplo un servicio gestionado con plan gratuito) en `OTEL_EXPORTER_OTLP_ENDPOINT`.

## 21. Fase 7: pruebas de punta a punta en CI

Los scripts `smoke-*.sh` (login y roles, cuenta, catálogo, portadas, compra, fallos de pago, promociones, notificaciones, envíos, identidad firmada y límite de peticiones) corren en **cada push y pull request**, contra el sistema completo en contenedores, dentro de GitHub Actions. El despliegue a Railway solo ocurre si también pasan: un cambio que rompa la saga, los pagos o la seguridad no llega a producción.

**`scripts/e2e.sh`** es lo mismo en local y en CI:
1. Crea `.env` y las llaves JWT si no existen (en CI siempre: secretos de un solo uso que mueren con el runner).
2. Construye la imagen y levanta infraestructura y los 9 servicios con `docker-compose.smoke.yml` (plazos cortos: el pedido vence en 60 s y la conciliación de pagos corre a los 10 s, para probar fallos sin esperar 15 minutos).
3. Espera a que **cada** servicio responda su `/health` (comprobado desde dentro de su contenedor), no un `sleep` fijo.
4. Corre los scripts en orden, con 61 s entre uno y otro: registro y login admiten 5 peticiones por minuto por IP y todas las pruebas salen de la misma.
5. Deja cada salida en `e2e-results/` (y los logs de los contenedores si algo falla), que GitHub guarda 7 días como artefacto.

**Orden del workflow:** `Tipos, lint y tests` → `Punta a punta` → (solo en `main`) `Desplegar infraestructura` / `Desplegar servicio` → `Gateway sano`.

**Costo:** unos 15 minutos por ejecución, sobre todo por las esperas entre scripts y la prueba de fallos de pago, que espera vencimientos reales. Los runners de GitHub son gratuitos en minutos limitados para repositorios privados; si se quedara corto, el primer recorte sería correr `e2e` solo en `main` y en pull requests, no en cada push a ramas.

## 22. Fase 8: envíos y despacho

**Direcciones.** Cada cliente guarda hasta 10 direcciones en `orders` (`/api/addresses`). La creación toma un bloqueo consultivo por cliente, así que dos peticiones simultáneas no pasan el límite. Nadie ve ni edita las direcciones de otro: responden 404, como si no existieran.

**Costo.** `orders` calcula el envío con la ciudad de la dirección: `LOCAL` si es la ciudad de la bodega (`SHIPPING_ORIGIN_CITY`, sin importar tildes, mayúsculas ni "D.C.") y `NATIONAL` si no. Las tarifas salen de `SHIPPING_LOCAL_CENTS` y `SHIPPING_NATIONAL_CENTS`. El carrito solo suma envío si se pasa `?addressId=`; el checkout exige la dirección.

**El pedido copia la dirección.** Se guarda una copia en el pedido, no una referencia: editar o borrar la dirección después no cambia a dónde va un pedido ya hecho.

**Envío gratis.** Es una regla más de promociones (`FREE_SHIPPING`), con las mismas condiciones que las demás: monto mínimo, categorías o libros, vigencia, usos y cupón. Se evalúa aparte de los descuentos de libros y se suma a ellos: un pedido puede tener 10 % en libros y además envío gratis. Si hay varias que dan envío gratis se usa una sola, primero las automáticas, para no gastar un cupón cuando no hace falta. El cupón de envío gratis sin dirección no se rechaza: el carrito explica que hay que elegir una.

`total = subtotal − descuento + envío − descuento de envío`, y la base de datos lo exige con un `CHECK`.

**Despacho.** Lo hace bodega (rol `WAREHOUSE`) o un admin, con `/api/admin/orders/:id/{prepare,ship,deliver}`:

```
CONFIRMED → PREPARING → SHIPPED (transportadora + guía) → DELIVERED
```

- Cada paso es una transición condicional en la base de datos y publica su evento (`order.preparing`, `order.shipped` con la guía, `order.delivered`) en la misma transacción, por el Outbox. Repetir un paso responde igual y no anuncia dos veces.
- Se puede despachar directo desde `CONFIRMED`; preparar es opcional.
- Bodega ve todos los pedidos y filtra la cola de despacho con `GET /api/orders?status=CONFIRMED`, en orden de llegada.
- **Cancelar:** el cliente o un admin pueden cancelar hasta `PREPARING`, con devolución. Despachado ya no se cancela. Bodega no cancela.

**Avisos.** `notifications` ya escuchaba todos los `order.*`, así que solo se añadieron los textos: "preparando" va solo por push; "va en camino" (con transportadora y guía) y "entregado" también por correo.

**Un fallo que apareció al añadir estados.** Antes, un `payment.succeeded` repetido para un pedido que ya no estaba en `PAYMENT_PENDING` se trataba como "pago tardío" y se devolvía el dinero. Con los estados nuevos, una entrega repetida del evento sobre un pedido ya despachado habría devuelto el pago de un pedido válido. Ahora, si el pedido ya está pagado (`CONFIRMED`, `PREPARING`, `SHIPPED`, `DELIVERED`), el evento repetido se ignora.

**Prueba:** `./scripts/smoke-shipping.sh`, también dentro de `scripts/e2e.sh` y de CI.

## 23. Fase 8: cuenta (confirmar email y contraseñas)

**Enlaces de un solo uso.** Confirmar el email y restablecer la contraseña usan un código aleatorio de 256 bits que llega por correo. `auth` guarda solo su hash SHA-256 en `account_tokens`, como hace con los refresh tokens. El código se marca usado con un `UPDATE` condicional (dos usos a la vez: gana uno), vence (24 h para confirmar, 30 min para restablecer) y pedir uno nuevo invalida los anteriores del mismo tipo.

**Quién envía el correo.** `auth` nunca envía correos: publica el evento por el Outbox (`user.registered` con el enlace de confirmación, `user.email-verification-requested`, `user.password-reset-requested`, `user.password-changed`) y `notifications` arma el correo. El código viaja en el evento porque el correo lo necesita, pero **la bandeja de avisos guarda un texto genérico, nunca el enlace**, y el logger censura cualquier campo `token`. Los enlaces apuntan a `APP_PUBLIC_URL` (la tienda web de la fase 9).

**Comprar exige el email confirmado.**
- El access token lleva la marca `emailVerified`, firmada por `auth`.
- El gateway la pone en el `actor` de cada petición, y el interceptor de identidad de cada servicio exige que, si el actor dice `emailVerified: true`, el token firmado también lo diga.
- `orders` rechaza el checkout con `EMAIL_NOT_VERIFIED` (403) si no está confirmado.
- Tras confirmar, hace falta un token nuevo (refresh o login), porque el anterior sigue diciendo "no verificado" hasta que vence (15 min).
- La migración marcó como confirmadas las cuentas que ya existían, y el admin inicial nace confirmado.

**Restablecer la contraseña.**
- `POST /api/auth/password-reset` responde **siempre 202 con el mismo cuerpo**, exista o no la cuenta: la respuesta no revela qué emails están registrados.
- Máximo 3 correos de cada tipo por usuario y hora (además del límite de 5 peticiones por minuto por IP del gateway). Pasado el límite se sigue respondiendo igual, sin enviar más correos.
- Al restablecerla se cierran **todas** las sesiones (refresh tokens), se quita el bloqueo por intentos fallidos y la cuenta queda confirmada, porque quien abrió el enlace demostró que el buzón es suyo.

**Cambiar la contraseña** (`POST /api/auth/password`): pide la actual, cierra las demás sesiones y devuelve una nueva para quien hizo el cambio. Los dos caminos envían el correo "Tu contraseña cambió", para que el dueño se entere si no fue él.

**Límite conocido:** un access token ya emitido sigue valiendo hasta que vence (15 min) aunque se cambie la contraseña; lo que se corta al instante son los refresh tokens.

**Prueba:** `./scripts/smoke-account.sh`, que saca los enlaces de los correos en Mailpit, como haría una persona. Los demás scripts confirman el email de sus clientes con `scripts/lib/confirm-email.sh` antes de comprar.

## 24. Fase 8: portadas de los libros

**Las imágenes no pasan por RabbitMQ ni por los servicios.** Subir una portada son tres pasos:

1. `POST /api/books/:id/cover/upload` con el tipo y el tamaño exacto del archivo. catalog responde una **URL firmada** de 10 minutos para un `PUT` directo al almacenamiento, válida solo para ese tipo y ese número de bytes (el almacenamiento rechaza cualquier otro con 403).
2. El cliente sube el original a esa URL. Queda en `uploads/<libro>/<id>`, que es **privado**: el original puede traer GPS y datos de la cámara.
3. `PUT /api/books/:id/cover` con el `uploadId` y la versión del libro. catalog lee el original, lo valida y lo reprocesa; guarda el resultado en `covers/<libro>/<id>-thumb.webp` (200 px) y `-detail.webp` (600 px), borra el original y anuncia `book.updated` con `changedFields: ["cover"]` por el Outbox.

`DELETE /api/books/:id/cover?version=N` la quita. Reemplazar o quitar una portada borra los archivos anteriores.

**Validación de la imagen** (`sharp`, en catalog):
- **Formato por el contenido**, no por el nombre ni por el `Content-Type` que declaró el navegador: solo JPEG, PNG o WebP, sin animación, de al menos 100 × 100 px.
- **Máximo 40 megapíxeles** declarados, contra las "bombas de descompresión" (un PNG de pocos KB puede declarar 8000 × 8000 px).
- Se **endereza** según la orientación del EXIF y se reescribe a WebP. `sharp` no copia metadatos al reescribir: **sin GPS, cámara ni fecha**. Los tests lo comprueban con una foto de prueba que sí los trae.
- Un archivo dañado, cortado o que no es imagen se rechaza con 400 y se borra.

**Almacenamiento compatible con S3**, con `@nestjs/storage` (disco S3; en los tests, su disco en memoria):
- **Local:** SeaweedFS en Docker (servicios `storage` y `storage-init`). MinIO dejó de publicar imágenes de Docker en 2025.
- **Permisos:** un usuario solo para catalog, limitado a su bucket. La lectura anónima solo alcanza `covers/`; `uploads/` es privado y sus archivos caducan en 1 día si nadie los confirma.
- **Dos direcciones:** catalog lee y escribe por la red interna (`http://storage:8333`), pero firma las subidas con la dirección pública (`COVERS_S3_PUBLIC_ENDPOINT`), porque la firma incluye el host al que llega el cliente.
- **Caché:** las portadas se sirven con `Cache-Control: public, max-age=31536000, immutable`. Cada subida tiene su propio id, así que una URL nunca cambia de contenido.
- **Sin configuración** (`COVERS_S3_ENDPOINT` vacío), catalog arranca igual y las rutas de portadas responden 503. Es el estado de Railway hasta elegir el almacenamiento: Cloudflare R2 o un bucket de Railway, cambiando solo variables.

**Coreografía.** `book.updated` lleva `coverThumbUrl`, y orders la guarda en su copia del libro para mostrarla en el carrito. Las líneas de un pedido no guardan la portada: el pedido registra lo que se compró, y la portada puede cambiar después.

**Prueba:** `./scripts/smoke-covers.sh` sube una foto de prueba con GPS y comprueba que la portada publicada no lo tiene, que el original no es público y que el almacenamiento rechaza un byte de más.

