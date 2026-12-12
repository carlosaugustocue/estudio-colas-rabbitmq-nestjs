# Librería online: NestJS + RabbitMQ

Proyecto de estudio: una plataforma de comercio electrónico de libros hecha con
microservicios que se comunican por colas. Incluye catálogo, inventario, pedidos,
promociones, pagos independientes con fallos simulados, notificaciones push y seguridad.

La arquitectura completa y el plan por fases están en [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

## Estado

| Fase | Contenido | Estado |
|---|---|---|
| 0 | Monorepo, infraestructura Docker, librerías base, gateway con health y ping | ✅ |
| 1 | auth + JWT y roles en el gateway | ✅ |
| 2 | Catálogo e inventario | ✅ |
| 3 | Pedido completo con saga y pagos | ✅ |
| 4 | Fallos de pago, reintentos, DLQ, idempotencia | ⏳ |
| 5 | Promociones | — |
| 6 | Push y email | — |
| 7 | Observabilidad, tests e2e, hardening | — |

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
pnpm start:payments
pnpm start:gateway-simulator  # la pasarela de pagos "externa" (puerto 4000)
pnpm start:gateway          # api-gateway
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
| `GET /api/cart` | con sesión | Carrito con precios y total |
| `PUT /api/cart/items/:bookId` | con sesión | `{ quantity }` de 0 a 10 (0 quita el libro); máximo 20 libros distintos |
| `DELETE /api/cart` | con sesión | Vacía el carrito |
| `POST /api/orders/checkout` | con sesión | `{ paymentToken }` → **202** con el pedido `PENDING`; la saga sigue por colas |
| `GET /api/orders?page=&pageSize=` | con sesión | Tus pedidos (el ADMIN ve todos) |
| `GET /api/orders/:id` | dueño o ADMIN | Pedido con líneas e historial de la saga; uno ajeno responde 404 |

Para pagar, el cliente primero tokeniza la tarjeta **en la pasarela** (`POST http://localhost:4000/v1/tokens` con `{ number, expMonth, expYear, cvc }`) y solo envía a la tienda el `tok_…` que recibe. Las tarjetas de prueba están en [ARQUITECTURA §2](docs/ARQUITECTURA.md#tarjetas-de-prueba-del-simulador).

Mensajes de la saga: orders envía los comandos `inventory.reserve`, `payment.charge`, `inventory.commit` e `inventory.release` (exchange `bookstore.commands`) y escucha `stock.reserved`, `stock.reservation-failed`, `payment.succeeded` y `payment.failed` en la cola `orders.saga`. Anuncia `order.placed`, `order.confirmed`, `order.rejected` y `order.payment-failed` para quien quiera escucharlos (notifications, en la fase 6).

`./scripts/smoke-checkout.sh` compra de punta a punta con cuatro escenarios: tarjeta aprobada (CONFIRMED y venta en el kardex), fondos insuficientes (PAYMENT_FAILED y reserva liberada), sin stock (REJECTED sin cobrar) y webhook duplicado (un solo cobro). También envía webhooks falsos, con otra clave y viejos, que se rechazan.

## Comandos

| Comando | Qué hace |
|---|---|
| `pnpm test` | Tests unitarios (Vitest) |
| `pnpm typecheck` | Verificación de tipos de todo el monorepo |
| `pnpm lint` | oxlint |
| `pnpm build <app>` | Compila una app (`api-gateway`, `auth`, `catalog`, `inventory`, `orders`, `payments`, `payment-gateway-simulator`) |
| `pnpm db:generate:<servicio>` | Genera una migración SQL tras cambiar el esquema (`auth`, `catalog`, `inventory`, `orders`, `payments`) |
| `pnpm infra:down` | Detiene la infraestructura (los datos quedan en volúmenes) |

## Estructura

```
apps/api-gateway     Entrada HTTP: verifica JWT, aplica roles y rate limit, habla con los servicios por RPC
apps/auth            Usuarios, contraseñas (argon2id), JWT RS256, refresh tokens rotativos
apps/catalog         Libros: alta, edición con bloqueo optimista, búsqueda, eventos book.*
apps/inventory       Stock por bodega, kardex, copia local de libros por eventos, stock.low, reservas
apps/orders          Carrito, pedidos y orquestador de la saga de checkout
apps/payments        Pagos independientes: cobra en la pasarela y recibe sus webhooks firmados
apps/payment-gateway-simulator  Pasarela externa de mentira (sin RabbitMQ ni base): tokeniza y cobra
libs/contracts       Exchanges, metadatos de mensajes y contratos de eventos (Zod)
libs/messaging       Conexión RabbitMQ, publicador, metadatos, DLQ, colas quorum, helpers RPC
libs/common          Validación de entorno, logs, conexión a Postgres, /health y arranque de servicios
infra/rabbitmq       init.sh: vhost, exchanges y un usuario por servicio
infra/postgres       Una base y un rol por servicio, aislados entre sí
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
