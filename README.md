# Librería online: NestJS + RabbitMQ

[![CI y despliegue](https://github.com/carlosaugustocue/estudio-colas-rabbitmq-nestjs/actions/workflows/ci-deploy.yml/badge.svg)](https://github.com/carlosaugustocue/estudio-colas-rabbitmq-nestjs/actions/workflows/ci-deploy.yml)
[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-blue.svg)](LICENSE)
![NestJS 12](https://img.shields.io/badge/NestJS-12-e0234e)
![RabbitMQ](https://img.shields.io/badge/RabbitMQ-colas-ff6600)

Proyecto de estudio: una tienda de libros en línea hecha con **9 microservicios NestJS**
que se comunican por **RabbitMQ**. No es un ejemplo de juguete: cubre lo que un sistema
real tiene que resolver, y cada pieza está probada de punta a punta en CI.

**Qué se puede aprender aquí:**

- **Mensajería:** eventos (coreografía), comandos y RPC sobre RabbitMQ, colas quorum,
  reintentos con espera, Dead Letter Queues, mensajes retrasados e idempotencia.
- **Consistencia entre servicios:** saga orquestada para el checkout (reserva → cobro →
  confirmación, con compensaciones), Outbox transaccional y una base de datos por servicio.
- **Pagos reales:** patrón Strategy con adaptadores para Wompi, Stripe y un simulador que
  falla a propósito (rechazos, timeouts, webhooks duplicados), circuit breaker,
  conciliación y devoluciones automáticas.
- **Seguridad:** JWT RS256, identidad firmada entre servicios, roles en dos capas, rate
  limit compartido en Redis, webhooks con firma HMAC, la tarjeta nunca entra al sistema.
- **Operación:** trazas distribuidas (OpenTelemetry + Jaeger), métricas y tablero en
  Grafana, Swagger, contenedores, despliegue continuo en Railway con GitHub Actions.

La arquitectura completa, las decisiones de cada fase y el plan están en
[docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

## Estado

| Fase | Contenido | Estado |
|---|---|---|
| 0 | Monorepo, infraestructura Docker, librerías base, gateway con health y ping | ✅ |
| 1 | auth + JWT y roles en el gateway | ✅ |
| 2 | Catálogo e inventario | ✅ |
| 3 | Pedido completo con saga y pagos | ✅ |
| 4 | Pasarelas Wompi y Stripe, fallos de pago, reintentos, plazos, cancelación y devoluciones, DLQ | ✅ |
| 5 | Promociones y cupones | ✅ |
| 6 | Notificaciones push y correo | ✅ |
| 7 | Contenedores y Railway con CI/CD ✅ · Outbox transaccional ✅ · identidad firmada ✅ · rate limit en Redis ✅ · Swagger ✅ · observabilidad ✅ · e2e en CI ✅ | ✅ |
| 8 | Envíos y despacho ✅ · cuenta (confirmar email, recuperar y cambiar contraseña) ✅ · portadas ✅ | ✅ |
| 9 | Tienda web y panel de admin y bodega | pendiente |

## Requisitos

- Node 22+, pnpm
- Docker con Docker Compose

## Puesta en marcha

```bash
pnpm install
./scripts/generate-env.sh   # crea .env (o añade las variables nuevas si ya existe)
./scripts/generate-jwt-keys.sh  # llaves RSA para firmar los JWT (solo la primera vez)
pnpm infra:up               # RabbitMQ, Postgres, Redis, Mailpit
pnpm start:auth             # cada servicio en su propia terminal
pnpm start:catalog
pnpm start:inventory
pnpm start:orders
pnpm start:promotions
pnpm start:payments
pnpm start:notifications
pnpm start:gateway-simulator  # la pasarela de pagos "externa" (puerto 4000)
pnpm start:gateway          # api-gateway
```

### Todo en contenedores

```bash
docker compose --profile apps up -d --build   # infraestructura + los 9 servicios
docker compose --profile apps down            # apagar (los datos quedan en los volúmenes)

# Con trazas, métricas y tablero (Jaeger :16686, Grafana :3100, Prometheus :9090)
docker compose --profile apps --profile observability up -d --build
```

Con los servicios en desarrollo (`pnpm start:*`), la telemetría se activa igual:
`NODE_OPTIONS="--import ./telemetry/instrumentation.mjs" OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 pnpm start:orders`
(Jaeger recibe en `localhost:4318` con el perfil `observability` levantado).

Una sola imagen (`Dockerfile` de la raíz) sirve para los 9 servicios: la variable
`APP` decide cuál arranca. Corre con `NODE_ENV=production` y usa los mismos puertos
de `.env`, así que los scripts `smoke-*.sh` prueban los contenedores sin cambios.
RabbitMQ y Postgres usan imágenes propias (`infra/rabbitmq`, `infra/postgres`) que se
configuran solas al arrancar (exchanges, usuarios, una base por servicio).

## Despliegue en Railway

> La demo pública en Railway está detenida por ahora; todo se puede correr en local con
> Docker (ver arriba).

```bash
railway login
./scripts/railway/deploy.sh setup    # proyecto, servicios, volúmenes y variables
./scripts/railway/deploy.sh deploy   # sube el código; Railway construye cada servicio
./scripts/railway/deploy.sh domains  # dominios públicos
./scripts/railway/verify.sh <url-gateway> <url-simulador> <url-mailpit>  # compra de punta a punta
```

- **Topología:** 9 servicios Node, RabbitMQ y Postgres (imágenes propias con volumen),
  Redis administrado por Railway y Mailpit como buzón de demostración.
- **Público:** solo el gateway, el simulador de pagos (ahí se tokenizan las tarjetas
  de prueba) y el buzón de Mailpit (con usuario y contraseña). El resto solo es
  alcanzable por la red privada de Railway.
- **Secretos:** el script los genera una vez en `.env.railway` y `secrets/railway-jwt/`
  (fuera de git). Cada secreto vive en un solo servicio de Railway y los demás lo leen
  con variables de referencia (`${{postgres.AUTH_DB_PASSWORD}}`). Ahí está también la
  contraseña del administrador inicial.
- **Pagos:** usa el simulador con `PAYMENTS_ALLOW_SIMULATOR_IN_PRODUCTION=true`, solo
  para demostración. Con llaves de Wompi o Stripe se cambia `PAYMENT_PROVIDER` en el
  servicio `payments` y se quita esa variable.
- **Llaves JWT:** en Railway van en variables (`JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY`); en
  local siguen siendo archivos (`JWT_*_KEY_PATH`).

### Despliegue continuo (GitHub Actions)

`.github/workflows/ci-deploy.yml`:

- **Cada push y pull request:** tipos, lint y tests unitarios.
- **Push a `main` con todo en verde:** despliega en Railway lo que cambió. Código
  (`apps/`, `libs/`, `Dockerfile`, dependencias) → los 9 servicios Node, de tres en
  tres; `infra/postgres` o `infra/rabbitmq` → solo esa pieza. Los cambios que solo
  tocan documentación no despliegan.
- **Al final:** comprueba que `GET /api/health` del gateway responda.
- Despliega lo que cambió desde el último commit de `main` que pasó el workflow completo, así que un despliegue bloqueado por un fallo se recupera en el siguiente push que pase.
- Se puede lanzar a mano desde la pestaña Actions (*Run workflow*): despliega los 9 servicios, y RabbitMQ y Postgres solo si se marca la casilla "infra".

Necesita en el repositorio (Settings → Secrets and variables → Actions):

| Nombre | Tipo | Valor |
|---|---|---|
| `RAILWAY_TOKEN` | secreto | token de proyecto de Railway (proyecto `libreria`, entorno `production`) |
| `RAILWAY_GATEWAY_URL` | variable | URL pública del gateway |

## Qué puedes ver

| Qué | Dónde |
|---|---|
| Panel de RabbitMQ (usuario/clave `RABBITMQ_ADMIN_*` de `.env`) | http://localhost:15672 |
| Estado del gateway, RabbitMQ y Redis | http://localhost:3000/api/health |
| **Documentación de la API (Swagger UI)**: todas las rutas, con *Try it out* y *Authorize* | http://localhost:3000/api/docs (en Railway: `<gateway>/api/docs`) |
| Documento OpenAPI (para generar clientes) | http://localhost:3000/api/docs-json |
| **Trazas de cada pedido (Jaeger)**: requiere `--profile observability` | http://localhost:16686 |
| **Tablero de colas, mensajes y API (Grafana)** | http://localhost:3100 |
| Métricas en bruto (Prometheus) | http://localhost:9090 |
| Bandeja de correos de prueba | http://localhost:8025 |
| Postgres (una base por servicio) | `localhost:5440` |
| Mensajes pendientes del outbox de un servicio | `select count(*) from nest_outbox.messages` en su base |

### Prueba de punta a punta

```bash
curl -i -X POST -H 'x-correlation-id: mi-prueba-0001' localhost:3000/api/diagnostics/ping
```

El gateway publica `system.ping` en `bookstore.events`, la cola `gateway.system-ping`
lo recibe, y el log muestra el mismo `correlationId` desde la petición HTTP hasta el
consumidor. Si el mensaje es inválido, termina en `gateway.system-ping.dlq`.

## API (fase 1)

Todas las rutas exigen `Authorization: Bearer <accessToken>` salvo las marcadas como públicas.

| Método y ruta | Acceso | Qué hace |
|---|---|---|
| `POST /api/auth/register` | público, 5/min | Crea un cliente y devuelve sesión |
| `POST /api/auth/login` | público, 5/min | Devuelve access token (15 min) y refresh token (7 días) |
| `POST /api/auth/refresh` | público | Rota el refresh token; reutilizar uno viejo revoca toda la sesión |
| `POST /api/auth/logout` | público | Revoca la sesión del refresh token |
| `GET /api/auth/me` | autenticado | Datos del usuario |
| `PATCH /api/users/:id/role` | solo ADMIN | Cambia el rol (`CUSTOMER`, `ADMIN`, `WAREHOUSE`) |

El primer admin se crea al arrancar `auth` con `AUTH_BOOTSTRAP_ADMIN_EMAIL` y `AUTH_BOOTSTRAP_ADMIN_PASSWORD` de `.env`.

`./scripts/smoke-auth.sh` recorre todos estos flujos contra el sistema en marcha (espera un minuto entre ejecuciones por el rate limit).

## API (fase 2)

| Método y ruta | Acceso | Qué hace |
|---|---|---|
| `GET /api/books?q=&category=&page=&pageSize=` | público | Busca libros activos (título, autor o ISBN) y añade su disponibilidad |
| `GET /api/books/:id` | público | Un libro activo con su disponibilidad |
| `POST /api/books` | solo ADMIN | Crea un libro (ISBN-13 validado, precio en centavos) |
| `PATCH /api/books/:id` | solo ADMIN | `{ version, changes }`: si la versión no es la actual → 409 |
| `PATCH /api/books/:id/status` | solo ADMIN | `{ version, active }`: desactiva o reactiva |
| `GET /api/admin/books`, `GET /api/admin/books/:id` | solo ADMIN | Igual que las públicas, pero incluye los desactivados |
| `GET /api/inventory/warehouses` | WAREHOUSE o ADMIN | Bodegas |
| `GET /api/inventory/books/:id` | WAREHOUSE o ADMIN | Stock por bodega |
| `POST /api/inventory/books/:id/movements` | WAREHOUSE o ADMIN | `RECEIPT`, `WRITE_OFF` o `ADJUSTMENT`; nunca deja el stock negativo |
| `GET /api/inventory/books/:id/movements` | WAREHOUSE o ADMIN | Kardex paginado |

Eventos: catalog publica `book.created`, `book.updated`, `book.price-changed`, `book.deactivated` y `book.reactivated`; inventory los consume en la cola `inventory.catalog-books` y publica `stock.low` al bajar del umbral (3 unidades).

`./scripts/smoke-catalog.sh` prueba la fase de punta a punta: el evento que registra el libro en inventario, el bloqueo optimista, 8 bajas simultáneas con 5 en stock, el kardex inmutable, `stock.low`, y mensajes duplicados, desordenados y corruptos inyectados en RabbitMQ.

## API (fase 3)

| Método y ruta | Acceso | Qué hace |
|---|---|---|
| `GET /api/cart?coupon=` | con sesión | Carrito con subtotal, descuentos y total; con `coupon` muestra cómo quedaría (no lo aparta) |
| `PUT /api/cart/items/:bookId` | con sesión | `{ quantity }` de 0 a 10 (0 quita el libro); máximo 20 libros distintos |
| `DELETE /api/cart` | con sesión | Vacía el carrito |
| `POST /api/orders/checkout` | con sesión | `{ payment: { token, acceptanceToken?, personalDataAuthToken? }, couponCode? }` → **202** con el pedido `PENDING`; la saga sigue por colas |
| `GET /api/orders?page=&pageSize=` | con sesión | Tus pedidos (el ADMIN ve todos) |
| `GET /api/orders/:id` | dueño o ADMIN | Pedido con líneas e historial de la saga; uno ajeno responde 404 |

Para pagar, el cliente primero tokeniza la tarjeta **en la pasarela** (`POST http://localhost:4000/v1/tokens` con `{ number, expMonth, expYear, cvc }`) y solo envía a la tienda el `tok_…` que recibe. Las tarjetas de prueba están en [ARQUITECTURA §2](docs/ARQUITECTURA.md#tarjetas-de-prueba-del-simulador).

Mensajes de la saga: orders envía los comandos `inventory.reserve`, `payment.charge`, `inventory.commit` e `inventory.release` (exchange `bookstore.commands`) y escucha `stock.reserved`, `stock.reservation-failed`, `payment.succeeded` y `payment.failed` en la cola `orders.saga`. Anuncia `order.placed`, `order.confirmed`, `order.rejected` y `order.payment-failed` para quien quiera escucharlos (notifications, en la fase 6).

`./scripts/smoke-checkout.sh` compra de punta a punta con cuatro escenarios: tarjeta aprobada (CONFIRMED y venta en el kardex), fondos insuficientes (PAYMENT_FAILED y reserva liberada), sin stock (REJECTED sin cobrar) y webhook duplicado (un solo cobro). También envía webhooks falsos, con otra clave y viejos, que se rechazan.

## API (fase 4)

| Método y ruta | Acceso | Qué hace |
|---|---|---|
| `GET /api/payments/config` | público | Pasarela activa, llave pública, URL para tokenizar y, con Wompi, los términos que el cliente debe aceptar |
| `POST /api/orders/:id/cancel` | dueño o ADMIN | Sin pagar: libera la reserva. Pagado: devuelve el dinero y las unidades vuelven a bodega |
| `GET /api/admin/dead-letters` | ADMIN | Mensajes en la DLQ de cada cola de inventory, orders, promotions, payments y notifications |
| `POST /api/admin/dead-letters/:servicio/replay` | ADMIN | `{ queue, limit }`: devuelve hasta 100 mensajes de la DLQ a su cola |

### Elegir la pasarela de pagos

En `.env`:

```bash
PAYMENT_PROVIDER=simulator          # simulator | wompi | stripe: la de los cobros nuevos
PAYMENT_PROVIDERS_ENABLED=          # otras que siguen activas (devoluciones y webhooks de pagos viejos)
WOMPI_PUBLIC_KEY=pub_test_…         # llaves de tu cuenta sandbox de Wompi
WOMPI_PRIVATE_KEY=prv_test_…
WOMPI_INTEGRITY_SECRET=test_integrity_…
WOMPI_EVENTS_SECRET=test_events_…
STRIPE_PUBLISHABLE_KEY=pk_test_…    # o las de Stripe en modo test
STRIPE_SECRET_KEY=sk_test_…
STRIPE_WEBHOOK_SECRET=whsec_…
```

Las llaves se sacan del panel de cada pasarela (cuenta de pruebas gratuita). Para recibir sus webhooks en tu máquina hace falta exponer `http://localhost:3005/webhooks/<pasarela>` con un túnel (por ejemplo `stripe listen --forward-to localhost:3005/webhooks/stripe`, o ngrok para Wompi) y registrar esa URL en su panel.

`./scripts/smoke-failures.sh` prueba los fallos con el simulador: reintentos con espera, webhook perdido rescatado por la conciliación, cancelación con devolución, devolución fallida, DLQ y plazo de pago vencido. Arranca orders y payments con `ORDERS_PAYMENT_TIMEOUT_SECONDS=60 PAYMENTS_RECONCILE_AFTER_SECONDS=10` para no esperar 15 minutos.

## API (fase 5)

| Método y ruta | Acceso | Qué hace |
|---|---|---|
| `POST /api/promotions` | ADMIN | Crea una promoción automática o un cupón (con `code`) |
| `GET /api/promotions?page=&pageSize=` | ADMIN | Lista con sus usos apartados y consumidos |
| `GET /api/promotions/:id` | ADMIN | Una promoción |
| `PUT /api/promotions/:id` | ADMIN | `{ version, definition }`: reemplaza la definición; con una versión vieja responde 409 |
| `POST /api/promotions/:id/active` | ADMIN | `{ active }`: activa o desactiva sin borrar |

Una promoción (`definition`):

```json
{
  "name": "Bienvenida",
  "code": "BIENVENIDO10",
  "rule": { "kind": "PERCENT", "percent": 10, "maxDiscountCents": 2000000 },
  "scope": { "categories": ["novela"], "bookIds": [] },
  "minSubtotalCents": 0,
  "stackable": false,
  "startsAt": "2026-01-01T00:00:00Z",
  "endsAt": "2026-12-31T23:59:59Z",
  "maxUses": null,
  "maxUsesPerCustomer": 1
}
```

Reglas: `PERCENT` (con tope opcional), `FIXED_AMOUNT` (`amountCents`) y `BUY_X_PAY_Y` (`buy`, `pay`: en cada grupo, las unidades más baratas salen gratis). Sin `code` se aplica sola; sin `scope` aplica a todo el pedido. Las no acumulables van solas; el sistema elige la combinación que más le conviene al cliente.

`./scripts/smoke-promotions.sh` prueba promociones automáticas y cupones de punta a punta: acumulación, "lleva 3, paga 2", el cobro con descuento, límites por cliente y totales, y la devolución del uso cuando el pago falla o el pedido se cancela.

## API (fase 6)

| Método y ruta | Acceso | Qué hace |
|---|---|---|
| `GET /api/notifications?page=&pageSize=&unreadOnly=` | con sesión | Tu bandeja (lo tuyo y las alertas de tu rol), con `unreadCount` |
| `POST /api/notifications/:id/read` | con sesión | Marca un aviso como leído (solo para ti) |
| `POST /api/notifications/read-all` | con sesión | Marca todos como leídos |
| `ws://localhost:3000/api/ws` | con token | Push en tiempo real (ver abajo) |

Qué genera un aviso:

| Evento | Para quién | Push | Correo |
|---|---|---|---|
| `user.registered` | el usuario | ✔ | bienvenida |
| `order.placed` | el cliente | ✔ | — |
| `order.confirmed`, `order.payment-failed`, `order.rejected`, `order.expired`, `order.cancelled` | el cliente | ✔ | ✔ |
| `stock.low` | ADMIN y WAREHOUSE | ✔ | al buzón `NOTIFICATIONS_OPS_EMAIL` |
| `payment.refund-failed` | ADMIN | ✔ | al buzón `NOTIFICATIONS_OPS_EMAIL` |

### El WebSocket de push

El navegador no puede poner cabeceras en un WebSocket y un token en la URL acabaría en los logs, así que el token va en el primer mensaje:

```text
→ { "event": "auth", "data": { "token": "<access token>" } }
← { "event": "ready", "data": { "expiresAt": "…" } }
← { "event": "notification", "data": { "id": "…", "type": "ORDER_CONFIRMED", "title": "…", "body": "…", "data": { "orderId": "…" } } }
```

Sin `auth` en 10 s, o con un token inválido, el servidor cierra con el código **4401**. También cierra cuando el token vence; para seguir conectado, envía `auth` otra vez con un token renovado. Máximo 5 conexiones por usuario (la más vieja se cierra con **4429**).

Para verlo en vivo desde la terminal:

```bash
ACCESS_TOKEN=<tu access token> node scripts/push-listen.mjs - 120
```

`./scripts/smoke-notifications.sh` lo prueba de punta a punta: push en vivo de cada cambio del pedido, correos en Mailpit, alertas de stock solo para admin y bodega, la bandeja con leídos por usuario y el reintento de un correo con Mailpit caído.

## Comandos

| Comando | Qué hace |
|---|---|
| `pnpm test` | Tests unitarios (Vitest) |
| `pnpm typecheck` | Verificación de tipos de todo el monorepo |
| `pnpm lint` | oxlint |
| `pnpm test:e2e` | Tests e2e de Vitest contra la infraestructura de desarrollo |
| `pnpm e2e:stack` | Sistema completo en contenedores y los 11 scripts de prueba (lo mismo que corre GitHub Actions; ~15 min) |
| `pnpm build <app>` | Compila una app (`api-gateway`, `auth`, `catalog`, `inventory`, `orders`, `promotions`, `payments`, `notifications`, `payment-gateway-simulator`) |
| `pnpm db:generate:<servicio>` | Genera una migración SQL tras cambiar el esquema (`auth`, `catalog`, `inventory`, `orders`, `promotions`, `payments`, `notifications`) |
| `pnpm infra:down` | Detiene la infraestructura (los datos quedan en volúmenes) |

## Estructura

```
apps/api-gateway     Entrada HTTP: verifica JWT, aplica roles y rate limit, habla con los servicios por RPC
apps/auth            Usuarios, contraseñas (argon2id), JWT RS256, refresh tokens rotativos
apps/catalog         Libros: alta, edición con bloqueo optimista, búsqueda, portadas, eventos book.*
apps/inventory       Stock por bodega, kardex, copia local de libros por eventos, stock.low, reservas
apps/orders          Carrito, direcciones, pedidos, despacho y orquestador de la saga de checkout
apps/promotions      Promociones automáticas y cupones con límites de uso
apps/payments        Pagos independientes: Wompi, Stripe o simulador; webhooks firmados y devoluciones
apps/notifications   Avisos push (WebSocket) y correos, por coreografía de eventos
apps/payment-gateway-simulator  Pasarela externa de mentira (sin RabbitMQ ni base): tokeniza y cobra
libs/contracts       Exchanges, metadatos de mensajes y contratos de eventos y RPC (Zod)
libs/messaging       Conexión RabbitMQ, publicador, outbox, DLQ, colas quorum, helpers RPC
libs/common          Validación de entorno, logs, conexión a Postgres, /health y arranque de servicios
infra/rabbitmq       init.sh: vhost, exchanges y un usuario por servicio
infra/postgres       Una base y un rol por servicio, aislados entre sí
infra/storage        SeaweedFS (compatible con S3) para las portadas
infra/observability  Jaeger, Prometheus y Grafana con el tablero ya cargado
scripts/             Generación de secretos, pruebas de punta a punta (smoke-*.sh) y despliegue
```

## Seguridad aplicada desde la fase 0

- Contraseñas aleatorias en `.env` (fuera de git); el servicio no arranca si falta o es inválida una variable, y el error nunca muestra su valor.
- Un usuario de RabbitMQ por servicio: solo puede crear colas con su prefijo, y ningún servicio declara exchanges.
- Una base de datos por servicio: ningún rol puede conectarse a la base de otro.
- Puertos publicados solo en `127.0.0.1`.
- Helmet, CORS restringido y logs que ocultan contraseñas, tokens y tarjetas.

## Seguridad de la fase 1

- **JWT RS256**: auth firma con la llave privada; el gateway solo tiene la pública (puede verificar, nunca emitir). Solo se acepta RS256, así que `alg=none` y HS256 se rechazan.
- **Contraseñas**: argon2id con parámetros OWASP; política mínima de 10 caracteres con mayúscula, minúscula y número.
- **Fuerza bruta**: rate limit de 5 peticiones por minuto en login y registro, y bloqueo de la cuenta 15 minutos tras 5 fallos seguidos.
- **Sin pistas**: el mismo error si el email no existe o si la clave es incorrecta, y el mismo tiempo de respuesta (se verifica un hash falso).
- **Refresh tokens**: opacos, de 256 bits, guardados solo como hash. Se rotan en cada uso, y si se reutiliza uno viejo se revoca toda la sesión.
- **Defensa en profundidad**: auth vuelve a validar cada mensaje y a comprobar en su base que quien cambia roles es ADMIN. Un admin no puede cambiar su propio rol.
- **Peticiones RPC con expiración**: si auth no responde en 5 s, RabbitMQ descarta la petición y el gateway devuelve 503.

## Seguridad de la fase 2

- **Roles en dos capas**: el gateway filtra por rol y cada servicio vuelve a comprobar el rol del `actor` (catálogo: ADMIN; bodega: WAREHOUSE o ADMIN).
- **Validación en ambos lados** con los mismos esquemas Zod: ISBN con dígito de control, precios enteros en centavos, cantidades acotadas y motivo obligatorio para bajas y ajustes.
- **Búsqueda segura**: consultas parametrizadas, y los comodines `%` y `_` del usuario se escapan.
- **Integridad del stock en la base**: `CHECK` contra stock negativo o reservas mayores que el stock, y kardex protegido con un trigger.

## Seguridad de la fase 3

- **La tarjeta nunca entra al sistema**: el cliente la tokeniza directamente en la pasarela; la tienda solo recibe un token de un solo uso, que se borra del pedido al cerrarlo. Ni el número ni el token aparecen en los logs.
- **Webhooks firmados**: HMAC-SHA256 sobre `marca de tiempo + cuerpo exacto`, comparado en tiempo constante. Sin firma, con otra clave o con más de 5 minutos de antigüedad (replay) → 401.
- **Nunca cobrar dos veces**: un pago por pedido (índice único), la `Idempotency-Key` hacia la pasarela es el id del pago, y cada webhook se procesa una sola vez (inbox). Si el monto del webhook no coincide con el pago, se ignora y se registra.
- **Clave de API del comercio** para cobrar en la pasarela, comparada en tiempo constante.
- **Pedidos privados**: un cliente solo ve los suyos; uno ajeno responde 404, como si no existiera.
- **Precio congelado**: el pedido copia el precio del momento de la compra; si catalog lo cambia después, el pedido no cambia.

## Seguridad de la fase 4

- **Secretos de cada pasarela solo en `.env`**: el servicio no arranca si falta una llave de una pasarela activa, y en producción rechaza el simulador y las llaves de sandbox. `GET /api/payments/config` solo devuelve la llave pública.
- **Webhooks de Wompi y Stripe verificados** con su firma (checksum SHA-256 / HMAC), comparada en tiempo constante; un webhook de una pasarela que no está activa responde 404.
- **El email del cobro sale del token de sesión**, no del cuerpo de la petición.
- **DLQ solo para ADMIN**, revisado también en cada servicio; solo se pueden reenviar mensajes de las colas propias del servicio.
- **Devolución automática** de cualquier cobro que llegue para un pedido ya cerrado: el cliente nunca paga por algo que no recibe.

## Seguridad de la fase 5

- **Solo ADMIN gestiona promociones**, comprobado en el gateway y otra vez en promotions.
- **El descuento lo calcula el servidor**: el cliente solo envía el código del cupón; nunca un monto ni un porcentaje.
- **Límites de uso sin carreras**: al apartar un uso se bloquean las filas de la promoción y se vuelve a contar en la misma transacción; dos compras simultáneas no pueden llevarse el último uso.
- **Lo que se ve es lo que se cobra**: el pedido guarda el descuento calculado sobre esas mismas líneas; si el carrito cambió mientras tanto, la compra se rechaza. Si promotions no responde, no se vende (503) en lugar de cobrar otro total.
- **Un pedido nunca queda gratis**: el descuento se recorta para que el total no baje de 1.000 COP.

## Seguridad de la fase 6

- **El WebSocket exige token** y lo verifica con la misma llave pública que HTTP; se cierra al vencer el token. Sin cookies, otra página no puede abrir el socket a nombre del usuario.
- **Cada quien recibe solo lo suyo**: el gateway entrega un aviso únicamente a las conexiones de su destinatario (o de su rol); la bandeja aplica el mismo filtro en la base de datos.
- **Correos sin inyección de HTML**: cada valor (por ejemplo, el nombre del usuario) se escapa al maquetar el correo.
- **Límites**: mensajes del WebSocket de máximo 8 KiB y 5 conexiones por usuario.
- **SMTP con TLS en producción** (`SMTP_STARTTLS=required`); credenciales solo por variables de entorno.

## Portadas (fase 8)

Subir la portada de un libro (solo ADMIN) son tres pasos: `POST /api/books/:id/cover/upload` con `contentType` y `contentLength` devuelve una URL firmada; se sube el archivo con `PUT` a esa URL; y `PUT /api/books/:id/cover` con el `uploadId` y la `version` la procesa y la publica. `DELETE /api/books/:id/cover?version=N` la quita.

- JPG, PNG o WebP de hasta 2 MB. Se publica en WebP (200 y 600 px) **sin metadatos**: ni GPS ni datos de la cámara.
- En local, el almacenamiento es SeaweedFS (compatible con S3) en http://localhost:8333; arranca con `docker compose up -d`.
- `./scripts/smoke-covers.sh` lo prueba de punta a punta.

## Cuenta (fase 8)

- **Confirmar el email:** el correo de bienvenida trae el enlace; `POST /api/auth/verify-email` con el código. `POST /api/auth/verify-email/resend` manda otro. **Sin confirmar no se compra** (403).
- **Olvidé mi contraseña:** `POST /api/auth/password-reset` (responde 202 siempre) y `POST /api/auth/password-reset/confirm` con el código del correo y la contraseña nueva. Cierra todas las sesiones.
- **Cambiar la contraseña:** `POST /api/auth/password` con la actual y la nueva.

`./scripts/smoke-account.sh` lo prueba de punta a punta sacando los enlaces de los correos en Mailpit.

## Envíos (fase 8)

- **Direcciones:** `GET/POST /api/addresses`, `PUT/DELETE /api/addresses/:id` (hasta 10 por cliente).
- **Carrito con envío:** `GET /api/cart?addressId=…`. Bogotá es LOCAL (8.000 COP) y el resto NACIONAL (15.000 COP); se configura con `SHIPPING_*`.
- **Checkout:** `addressId` es obligatorio; el pedido guarda una copia de la dirección.
- **Envío gratis:** promoción con `"rule": {"kind": "FREE_SHIPPING"}`, automática o con cupón.
- **Despacho (bodega o admin):** `POST /api/admin/orders/:id/prepare`, `/ship` (con `carrier` y `trackingNumber`) y `/deliver`. Cola de despacho: `GET /api/orders?status=CONFIRMED`.

`./scripts/smoke-shipping.sh` lo prueba de punta a punta: costos por ciudad, envío gratis, despacho con guía, permisos y los avisos por push y correo.

## Seguridad de la fase 7

- **Identidad firmada en cada RPC**: el gateway reenvía el token del usuario (`x-actor-token`) y cada servicio verifica la firma de auth y que coincida con el `actor`. Un servicio comprometido ya no puede pedir nada "como ADMIN". Prueba: `./scripts/smoke-identity.sh`.
- **Ningún evento se pierde**: Outbox transaccional en cada servicio (ver `docs/ARQUITECTURA.md`, secciones 16 y 17).
- **Límite de peticiones compartido**: la cuenta vive en Redis, así que vale para todas las instancias del gateway y sobrevive a reinicios y despliegues. Si Redis falla, las peticiones pasan sin límite en vez de caer la API. Prueba: `./scripts/smoke-ratelimit.sh`.

## Licencia

[MIT](LICENSE) © 2026 Carlos Augusto Aranzazu Jinete. Puedes usar, copiar y modificar el
código libremente, siempre que conserves el aviso de copyright y de licencia.
