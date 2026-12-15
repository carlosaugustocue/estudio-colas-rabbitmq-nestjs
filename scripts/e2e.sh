#!/usr/bin/env bash
# Pruebas de punta a punta contra el sistema completo en contenedores: levanta
# infraestructura y los 9 servicios (con plazos cortos, docker-compose.smoke.yml),
# espera a que todos respondan /health y corre los scripts smoke-*.sh en orden.
#
#   ./scripts/e2e.sh                  # todo
#   ./scripts/e2e.sh checkout auth    # solo esos
#   E2E_SKIP_BUILD=1 ./scripts/e2e.sh # sin reconstruir la imagen
#
# Lo usa GitHub Actions en cada push y pull request. Cada salida queda en
# e2e-results/<script>.out (y los logs de los contenedores si algo falla).
# Sale con error si falla cualquier script.
set -uo pipefail
cd "$(dirname "$0")/.."

ALL_SCRIPTS=(auth account catalog covers checkout failures promotions notifications shipping identity ratelimit)
SCRIPTS=("${@:-${ALL_SCRIPTS[@]}}")
# Registro y login admiten 5 peticiones por minuto por IP, y todas las pruebas
# salen de la misma: entre script y script se espera a que se vacíe la ventana.
GAP_SECONDS=${E2E_GAP_SECONDS:-61}
READY_TIMEOUT_SECONDS=${E2E_READY_TIMEOUT_SECONDS:-240}
RESULTS=e2e-results
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.smoke.yml --profile apps)

log() { printf '\n▶ %s\n' "$*"; }

# Secretos de prueba: se crean si no existen (en CI, siempre).
[[ -f .env ]] || ./scripts/generate-env.sh
if [[ ! -f secrets/jwt/private.pem ]]; then
  ./scripts/generate-jwt-keys.sh
  # Llaves de un solo uso: los contenedores corren como "node" (uid 1000) y en
  # GitHub Actions el dueño del archivo es otro uid, así que 600 no basta para
  # leerlas. Las llaves que ya existían (las tuyas) no se tocan.
  chmod 755 secrets secrets/jwt
  chmod 644 secrets/jwt/private.pem
fi
set -a; . ./.env; set +a

rm -rf "$RESULTS" && mkdir -p "$RESULTS"

if [[ "${E2E_SKIP_BUILD:-}" != 1 ]]; then
  log "Construyendo imágenes"
  "${COMPOSE[@]}" build >"$RESULTS/build.log" 2>&1 \
    || { tail -40 "$RESULTS/build.log"; echo "La construcción falló" >&2; exit 1; }
fi

log "Levantando el sistema"
"${COMPOSE[@]}" up -d >"$RESULTS/up.log" 2>&1 \
  || { cat "$RESULTS/up.log"; echo "docker compose up falló" >&2; exit 1; }

# Servicio → variable con su puerto (dentro de su contenedor) y ruta de salud.
declare -A HEALTH=(
  [api-gateway]="GATEWAY_PORT /api/health"
  [auth]="AUTH_PORT /health"
  [catalog]="CATALOG_PORT /health"
  [inventory]="INVENTORY_PORT /health"
  [orders]="ORDERS_PORT /health"
  [promotions]="PROMOTIONS_PORT /health"
  [payments]="PAYMENTS_PORT /health"
  [notifications]="NOTIFICATIONS_PORT /health"
)

is_ready() {
  local service=$1 var path
  read -r var path <<<"${HEALTH[$service]}"
  "${COMPOSE[@]}" exec -T "$service" node -e \
    "fetch('http://localhost:'+process.env.$var+'$path').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" \
    >/dev/null 2>&1
}

log "Esperando a que los servicios respondan /health (máx. ${READY_TIMEOUT_SECONDS}s)"
deadline=$((SECONDS + READY_TIMEOUT_SECONDS))
pending=("${!HEALTH[@]}")
while ((${#pending[@]} > 0)); do
  still=()
  for service in "${pending[@]}"; do
    is_ready "$service" || still+=("$service")
  done
  pending=("${still[@]}")
  ((${#pending[@]} == 0)) && break
  if ((SECONDS >= deadline)); then
    echo "No respondieron a tiempo: ${pending[*]}" >&2
    "${COMPOSE[@]}" logs --no-color >"$RESULTS/containers.log" 2>&1
    exit 1
  fi
  sleep 3
done
echo "  todos sanos"

failed=()
for i in "${!SCRIPTS[@]}"; do
  name=${SCRIPTS[$i]}
  ((i > 0)) && sleep "$GAP_SECONDS"
  log "smoke-$name"
  started=$SECONDS
  ./scripts/smoke-"$name".sh >"$RESULTS/$name.out" 2>&1
  code=$?
  ok=$(grep -c '✔' "$RESULTS/$name.out")
  ko=$(grep -c '✘' "$RESULTS/$name.out")
  printf '  %s: %s ✔ · %s ✘ · %ss\n' "$name" "$ok" "$ko" $((SECONDS - started))
  if ((code != 0)); then
    failed+=("$name")
    grep '✘' "$RESULTS/$name.out" | sed 's/^/    /'
    tail -5 "$RESULTS/$name.out" | sed 's/^/    /'
  fi
done

if ((${#failed[@]} > 0)); then
  "${COMPOSE[@]}" logs --no-color >"$RESULTS/containers.log" 2>&1
  echo
  echo "Fallaron: ${failed[*]} (detalle en $RESULTS/)" >&2
  exit 1
fi
echo
echo "Punta a punta: ${#SCRIPTS[@]} de ${#SCRIPTS[@]} scripts en verde."
