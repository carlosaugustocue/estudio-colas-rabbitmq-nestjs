#!/usr/bin/env bash
# Prueba de humo del límite de peticiones en Redis (fase 7), contra el sistema
# en contenedores (docker compose --profile apps up). El login admite 5 intentos
# por minuto por IP; se gastan 5, se REINICIA el gateway y el sexto debe dar 429:
# la cuenta vive en Redis, no en la memoria del proceso que se reinició.
# Ojo: deja el login bloqueado ~1 minuto para esta IP. Córrelo al final.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

API="http://localhost:${GATEWAY_PORT:-3000}/api"
FAILS=0
ok()   { printf '  ✔ %s\n' "$1"; }
fail() { printf '  ✘ %s\n' "$1"; FAILS=$((FAILS + 1)); }
expect_eq() { if [[ "$2" == "$3" ]]; then ok "$1 ($2)"; else fail "$1: esperado $3, llegó $2"; fi; }

# Un email que no existe: no toca el bloqueo de cuentas de auth, solo el límite por IP.
# Credenciales inventadas en cada ejecución: así no queda ningún par fijo en el repo.
FAKE_PASS="NoExiste-$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"
login_body() { printf '{"email":"nadie.%s@libros.co","password":"%s"}' "$RANDOM" "$FAKE_PASS"; }
login() {
  curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
    "$API/auth/login" -d "$(login_body)"
}
throttle_keys() {
  docker compose exec -T redis redis-cli -a "$REDIS_PASSWORD" --no-auth-warning \
    --scan --pattern 'throttle:*' | wc -l
}

docker compose ps --status running --services | grep -qx api-gateway \
  || { echo "El gateway no corre en contenedor: levanta el sistema con docker compose --profile apps up -d"; exit 1; }

echo "1. Cinco intentos de login permitidos"
CODES=""
for _ in 1 2 3 4 5; do CODES+="$(login) "; done
expect_eq "los 5 intentos llegan a auth (credenciales inválidas)" "$CODES" "401 401 401 401 401 "
(( $(throttle_keys) > 0 )) && ok "la cuenta está en Redis (claves throttle:*)" || fail "no hay claves throttle:* en Redis"

echo "2. Reinicio del gateway"
docker compose restart api-gateway >/dev/null 2>&1
for _ in $(seq 1 60); do
  curl -sf "$API/health" >/dev/null 2>&1 && break
  sleep 1
done
curl -sf "$API/health" >/dev/null && ok "el gateway volvió" || fail "el gateway no volvió"

echo "3. El límite sobrevivió al reinicio"
HEADERS=$(curl -s -D - -o /dev/null -X POST -H 'content-type: application/json' \
  "$API/auth/login" -d "$(login_body)")
CODE=$(echo "$HEADERS" | head -1 | awk '{print $2}')
expect_eq "el sexto intento, ya con el gateway nuevo" "$CODE" 429
echo "$HEADERS" | grep -qi '^retry-after: [0-9]' && ok "responde Retry-After" || fail "falta Retry-After"

echo "4. Las demás rutas siguen con su propio límite"
expect_eq "el catálogo responde" "$(curl -s -o /dev/null -w '%{http_code}' "$API/books")" 200

echo
if (( FAILS == 0 )); then echo "Límite en Redis: todo OK"; else echo "Límite en Redis: $FAILS fallos"; exit 1; fi
