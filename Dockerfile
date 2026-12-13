#
# Una sola imagen para los 9 servicios Node. Cuál arranca lo decide APP:
#   docker run -e APP=orders ...        (api-gateway, auth, catalog, inventory,
#                                        orders, promotions, payments,
#                                        notifications, payment-gateway-simulator)
# Así se compila una vez y en local, en CI o en Railway se usa la misma imagen.

ARG NODE_IMAGE=node:22-bookworm-slim

# ── Dependencias (todas, para compilar) ──────────────────────
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# ── Compilación de todas las apps ────────────────────────────
FROM deps AS build
# Con APP (Railway la pasa al build), solo se compila esa app: menos tiempo y
# memoria. Sin APP (docker compose), se compilan las 9 en una sola imagen.
ARG APP=""
COPY . .
RUN set -e; \
    apps="${APP:-api-gateway auth catalog inventory orders promotions payments notifications payment-gateway-simulator}"; \
    for app in $apps; do \
      pnpm exec nest build "$app"; \
    done; \
    # Las migraciones SQL viajan con la imagen, en la misma ruta relativa.
    mkdir -p /out; \
    for dir in apps/*/drizzle; do \
      mkdir -p "/out/$dir" && cp -r "$dir/." "/out/$dir/"; \
    done

# ── Solo dependencias de producción ──────────────────────────
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

# ── Imagen final ─────────────────────────────────────────────
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    # En contenedores, escuchar en la red privada (IPv4 e IPv6).
    HTTP_HOST=:: \
    LOG_LEVEL=info
COPY --chown=node:node package.json ./
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /out/apps ./apps
# Telemetría: se carga antes que Nest y solo se activa si hay a dónde enviar.
COPY --chown=node:node telemetry ./telemetry
USER node
# exec: el proceso Node recibe SIGTERM directamente y cierra limpio.
CMD ["sh", "-c", "test -n \"$APP\" || { echo 'Falta la variable APP' >&2; exit 1; }; exec node --import ./telemetry/instrumentation.mjs \"dist/apps/$APP/main.js\""]
