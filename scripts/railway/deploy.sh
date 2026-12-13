#!/usr/bin/env bash
# Despliega la librería completa en un proyecto nuevo de Railway.
#
#   ./scripts/railway/deploy.sh setup    crea proyecto, servicios, volúmenes y variables
#   ./scripts/railway/deploy.sh deploy   sube el código y construye cada servicio
#   ./scripts/railway/deploy.sh domains  crea los dominios públicos
#   ./scripts/railway/deploy.sh all      las tres cosas, en orden
#
# Requisitos: railway CLI con sesión iniciada (railway login) y openssl.
#
# Secretos:
#   - Se generan una vez en .env.railway y secrets/railway-jwt/ (ambos fuera de git).
#   - Cada secreto vive en UN servicio de Railway (postgres, rabbitmq, auth…) y
#     los demás lo leen con variables de referencia: ${{postgres.AUTH_DB_PASSWORD}}.
#   - El script nunca imprime valores.
#
# Público en internet: api-gateway, el simulador de pagos (los clientes
# tokenizan ahí la tarjeta de prueba) y el buzón de Mailpit (con contraseña).
# Todo lo demás solo es alcanzable por la red privada de Railway.
set -euo pipefail

cd "$(dirname "$0")/../.."

PROJECT_NAME="${RAILWAY_PROJECT_NAME:-libreria}"
ENV_FILE=.env.railway
JWT_DIR=secrets/railway-jwt

# Servicio de Railway → app de la imagen (variable APP).
declare -A APPS=(
  [api-gateway]=api-gateway
  [auth]=auth
  [catalog]=catalog
  [inventory]=inventory
  [orders]=orders
  [promotions]=promotions
  [payments]=payments
  [notifications]=notifications
  [simulator]=payment-gateway-simulator
)
APP_ORDER=(simulator auth catalog inventory promotions orders payments notifications api-gateway)
SERVICES_WITH_DB=(auth catalog inventory orders promotions payments notifications)
RABBIT_USERS=(gateway auth catalog inventory orders promotions payments notifications)

log() { printf '\n\033[1m→ %s\033[0m\n' "$*"; }
upper() { echo "$1" | tr '[:lower:]-' '[:upper:]_'; }

random_secret() {
  local secret
  until [[ "${secret:-}" =~ [a-z] && "$secret" =~ [A-Z] && "$secret" =~ [0-9] ]]; do
    secret=$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32)
  done
  echo "$secret"
}

# ── Secretos locales ─────────────────────────────────────────
ensure_secrets() {
  if [[ ! -f "$ENV_FILE" ]]; then
    log "Generando secretos de producción en $ENV_FILE"
    umask 077
    {
      echo "# Secretos del despliegue en Railway. NO subir a git."
      echo "POSTGRES_ADMIN_PASSWORD=$(random_secret)"
      for svc in "${SERVICES_WITH_DB[@]}"; do
        echo "$(upper "$svc")_DB_PASSWORD=$(random_secret)"
      done
      echo "RABBITMQ_ADMIN_PASSWORD=$(random_secret)"
      for user in "${RABBIT_USERS[@]}"; do
        echo "RABBITMQ_$(upper "$user")_PASSWORD=$(random_secret)"
      done
      echo "PAYMENT_GATEWAY_API_KEY=$(random_secret)"
      echo "PAYMENT_WEBHOOK_SECRET=$(random_secret)"
      echo "AUTH_BOOTSTRAP_ADMIN_EMAIL=admin@libreria.local"
      echo "AUTH_BOOTSTRAP_ADMIN_PASSWORD=$(random_secret)"
      echo "MAILPIT_UI_USER=buzon"
      echo "MAILPIT_UI_PASSWORD=$(random_secret)"
    } > "$ENV_FILE"
  fi
  if [[ ! -f "$JWT_DIR/private.pem" ]]; then
    log "Generando llaves JWT de producción en $JWT_DIR"
    mkdir -p "$JWT_DIR" && chmod 700 secrets "$JWT_DIR"
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 \
      -out "$JWT_DIR/private.pem" 2>/dev/null
    openssl pkey -in "$JWT_DIR/private.pem" -pubout -out "$JWT_DIR/public.pem"
    chmod 600 "$JWT_DIR/private.pem"
  fi
  set -a; . "./$ENV_FILE"; set +a
}

# ── Railway ──────────────────────────────────────────────────
existing_services() {
  railway status --json 2>/dev/null | python3 -c '
import json, sys
d = json.load(sys.stdin)
for e in d.get("services", {}).get("edges", []):
    print(e["node"]["name"])
' || true
}

has_service() { existing_services | grep -qx "$1"; }

ensure_project() {
  if railway status --json >/dev/null 2>&1 \
     && [[ "$(railway status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')" == "$PROJECT_NAME" ]]; then
    return
  fi
  log "Creando el proyecto $PROJECT_NAME"
  railway init --name "$PROJECT_NAME" >/dev/null
}

ensure_service() {
  local name=$1; shift
  if ! has_service "$name"; then
    railway add --service "$name" "$@" >/dev/null
    echo "   servicio $name creado"
  fi
}

# Fija variables sin redesplegar. Los valores nunca se imprimen.
set_vars() {
  local svc=$1; shift
  railway variable set --service "$svc" --skip-deploys "$@" >/dev/null
}

set_var_stdin() {
  local svc=$1 key=$2 file=$3
  railway variable set --service "$svc" --skip-deploys --stdin "$key" < "$file" >/dev/null
}

service_id() {
  railway status --json | python3 -c '
import json, sys
name = sys.argv[1]
d = json.load(sys.stdin)
print(next(e["node"]["id"] for e in d["services"]["edges"] if e["node"]["name"] == name))
' "$1"
}

ensure_volume() {
  local svc=$1 mount=$2
  if ! railway volume list --json 2>/dev/null | grep -q "\"$mount\""; then
    # Con el nombre del servicio, la CLI (v5.75) falla; con su ID funciona.
    railway volume --service "$(service_id "$svc")" add --mount-path "$mount" --json >/dev/null
    echo "   volumen $svc:$mount"
  fi
}

ref() { echo "\${{$1.$2}}"; }

setup() {
  ensure_secrets
  ensure_project

  log "Infraestructura"
  ensure_service postgres
  ensure_service rabbitmq
  ensure_service mailpit --image axllent/mailpit:v1.27
  has_service Redis || { railway add --database redis >/dev/null; echo "   servicio Redis creado"; }
  ensure_volume postgres /var/lib/postgresql/data
  ensure_volume rabbitmq /var/lib/rabbitmq

  local db_vars=(POSTGRES_USER=postgres "POSTGRES_PASSWORD=$POSTGRES_ADMIN_PASSWORD"
    PGDATA=/var/lib/postgresql/data/pgdata)
  for svc in "${SERVICES_WITH_DB[@]}"; do
    local key; key="$(upper "$svc")_DB_PASSWORD"
    db_vars+=("$key=${!key}")
  done
  set_vars postgres "${db_vars[@]}"

  local rabbit_vars=(RABBITMQ_VHOST=bookstore RABBITMQ_ADMIN_USER=admin
    "RABBITMQ_ADMIN_PASSWORD=$RABBITMQ_ADMIN_PASSWORD"
    RABBITMQ_DEFAULT_USER=admin "RABBITMQ_DEFAULT_PASS=$RABBITMQ_ADMIN_PASSWORD"
    # Nombre de nodo fijo: el hostname cambia en cada despliegue y los datos
    # del volumen van ligados al nombre del nodo.
    RABBITMQ_NODENAME=rabbit@localhost)
  for user in "${RABBIT_USERS[@]}"; do
    local key; key="RABBITMQ_$(upper "$user")_PASSWORD"
    rabbit_vars+=("$key=${!key}")
  done
  set_vars rabbitmq "${rabbit_vars[@]}"

  set_vars mailpit "MP_UI_AUTH=$MAILPIT_UI_USER:$MAILPIT_UI_PASSWORD" MP_MAX_MESSAGES=1000
  # Mailpit es una imagen: Railway la desplegó al crear el servicio, antes de
  # tener la contraseña. Se redespliega para que nunca quede abierto.
  railway redeploy --service mailpit --yes >/dev/null

  log "Servicios de la librería"
  for svc in "${APP_ORDER[@]}"; do
    ensure_service "$svc"
  done

  # Comunes a todos: dónde están RabbitMQ y Postgres en la red privada.
  local common=(
    "RABBITMQ_HOST=$(ref rabbitmq RAILWAY_PRIVATE_DOMAIN)" RABBITMQ_PORT=5672
    "RABBITMQ_VHOST=$(ref rabbitmq RABBITMQ_VHOST)"
    "POSTGRES_HOST=$(ref postgres RAILWAY_PRIVATE_DOMAIN)" POSTGRES_PORT=5432
    LOG_LEVEL=info
  )
  for svc in "${APP_ORDER[@]}"; do
    local vars=("${common[@]}" "APP=${APPS[$svc]}")
    if [[ " ${SERVICES_WITH_DB[*]} " == *" $svc "* ]]; then
      local key; key="$(upper "$svc")_DB_PASSWORD"
      vars+=("$key=$(ref postgres "$key")")
    fi
    local rabbit_user=$svc
    [[ $svc == api-gateway ]] && rabbit_user=gateway
    if [[ $svc != simulator ]]; then
      local rkey; rkey="RABBITMQ_$(upper "$rabbit_user")_PASSWORD"
      vars+=("$rkey=$(ref rabbitmq "$rkey")")
    fi
    set_vars "$svc" "${vars[@]}"
  done

  set_vars api-gateway GATEWAY_PORT=3000 TRUST_PROXY_HOPS=2 \
    "REDIS_HOST=$(ref Redis REDISHOST)" "REDIS_PORT=$(ref Redis REDISPORT)" \
    "REDIS_PASSWORD=$(ref Redis REDISPASSWORD)"
  # Llave pública en todos los servicios del bus: cada uno verifica el token
  # del usuario que llega en cada RPC (identidad firmada, fase 7).
  for svc in api-gateway auth catalog inventory orders promotions payments notifications; do
    set_var_stdin "$svc" JWT_PUBLIC_KEY "$JWT_DIR/public.pem"
  done

  set_vars auth AUTH_PORT=3001 JWT_KEY_ID=libreria-railway-1 JWT_ACCESS_TTL_SECONDS=900 \
    "AUTH_BOOTSTRAP_ADMIN_EMAIL=$AUTH_BOOTSTRAP_ADMIN_EMAIL" \
    "AUTH_BOOTSTRAP_ADMIN_PASSWORD=$AUTH_BOOTSTRAP_ADMIN_PASSWORD"
  set_var_stdin auth JWT_PRIVATE_KEY "$JWT_DIR/private.pem"

  set_vars catalog CATALOG_PORT=3002
  set_vars inventory INVENTORY_PORT=3003
  set_vars orders ORDERS_PORT=3004 ORDERS_PAYMENT_TIMEOUT_SECONDS=900
  set_vars promotions PROMOTIONS_PORT=3006 PROMOTIONS_RESERVATION_TTL_SECONDS=3600

  set_vars simulator SIMULATOR_PORT=4000 SIMULATOR_WEBHOOK_DELAY_MS=300 \
    "PAYMENT_GATEWAY_API_KEY=$PAYMENT_GATEWAY_API_KEY" \
    "PAYMENT_WEBHOOK_SECRET=$PAYMENT_WEBHOOK_SECRET" \
    # payments y el simulador se llaman entre sí: con referencias, el primero en
    # arrancar vería vacía la dirección del otro. Los dominios privados de
    # Railway son siempre <servicio>.railway.internal.
    "PAYMENTS_WEBHOOK_URL=http://payments.railway.internal:3005/webhooks/simulator"

  set_vars payments PAYMENTS_PORT=3005 PAYMENT_PROVIDER=simulator \
    PAYMENTS_ALLOW_SIMULATOR_IN_PRODUCTION=true PAYMENTS_RECONCILE_AFTER_SECONDS=120 \
    "PAYMENT_GATEWAY_URL=http://simulator.railway.internal:4000" \
    "PAYMENT_GATEWAY_API_KEY=$(ref simulator PAYMENT_GATEWAY_API_KEY)" \
    "PAYMENT_WEBHOOK_SECRET=$(ref simulator PAYMENT_WEBHOOK_SECRET)"

  set_vars notifications NOTIFICATIONS_PORT=3007 \
    "SMTP_HOST=$(ref mailpit RAILWAY_PRIVATE_DOMAIN)" SMTP_PORT=1025 SMTP_STARTTLS=never \
    "MAIL_FROM=Librería <no-reply@libreria.local>" NOTIFICATIONS_OPS_EMAIL=bodega@libreria.local

  log "Listo. Siguiente: ./scripts/railway/deploy.sh deploy"
}

deploy() {
  log "Subiendo infraestructura"
  railway up infra/postgres --path-as-root --service postgres --detach >/dev/null
  railway up infra/rabbitmq --path-as-root --service rabbitmq --detach >/dev/null
  echo "   postgres y rabbitmq en construcción"

  log "Subiendo los servicios (cada uno construye la imagen del Dockerfile)"
  for svc in "${APP_ORDER[@]}"; do
    railway up --service "$svc" --detach >/dev/null
    echo "   $svc"
  done
  log "Despliegues en marcha. Sigue el progreso en el panel o con: railway logs -s <servicio>"
}

domains() {
  log "Dominios públicos"
  railway domain --service api-gateway --port 3000
  railway domain --service simulator --port 4000
  railway domain --service mailpit --port 8025
}

case "${1:-}" in
  setup) setup ;;
  deploy) deploy ;;
  domains) domains ;;
  all) setup; deploy; domains ;;
  *) sed -n '2,8p' "$0"; exit 1 ;;
esac
