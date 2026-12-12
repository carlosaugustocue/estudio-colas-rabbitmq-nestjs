#!/usr/bin/env bash
# Prueba de humo de la fase 1 contra el gateway en marcha (localhost:3000).
# Requiere: infraestructura arriba, auth y api-gateway corriendo.
# Ojo: login y registro permiten 5 peticiones por minuto por IP; espera un
# minuto entre ejecuciones.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

API="http://localhost:${GATEWAY_PORT:-3000}/api"
EMAIL="cliente.$(date +%s)@libros.co"
PASS='Lectora2026x'
FAILS=0

json() { python3 -c "import sys,json; print(json.load(sys.stdin)$1)"; }

# check <descripción> <código esperado> <curl args...>  → deja el cuerpo en $BODY
check() {
  local desc="$1" expected="$2"; shift 2
  local out code
  out=$(curl -s -w '\n%{http_code}' "$@")
  code="${out##*$'\n'}"
  BODY="${out%$'\n'*}"
  if [[ "$code" == "$expected" ]]; then
    printf '  ✔ %-62s %s\n' "$desc" "$code"
  else
    printf '  ✘ %-62s esperado %s, llegó %s: %s\n' "$desc" "$expected" "$code" "$BODY"
    FAILS=$((FAILS + 1))
  fi
}

# check_post <descripción> <código> <ruta> <json>
check_post() { check "$1" "$2" -X POST -H 'content-type: application/json' "$API/$3" -d "$4"; }

echo "Registro"
check_post "registro de cliente" 201 auth/register "{\"email\":\"$EMAIL\",\"password\":\"$PASS\",\"fullName\":\"Ana Lectora\"}"
ACCESS=$(echo "$BODY" | json "['accessToken']")
REFRESH=$(echo "$BODY" | json "['refreshToken']")
USER_ID=$(echo "$BODY" | json "['user']['id']")
check_post "email repetido → 409" 409 auth/register "{\"email\":\"$EMAIL\",\"password\":\"$PASS\",\"fullName\":\"Otra\"}"
check_post "contraseña débil → 400" 400 auth/register '{"email":"debil@libros.co","password":"123","fullName":"Débil"}'

echo "Autenticación y roles"
check "/auth/me sin token → 401" 401 "$API/auth/me"
check "/auth/me con token falso → 401" 401 -H 'authorization: Bearer abc.def.ghi' "$API/auth/me"
check "/auth/me con token → 200" 200 -H "authorization: Bearer $ACCESS" "$API/auth/me"
check "cliente intenta cambiar roles → 403" 403 -X PATCH -H "authorization: Bearer $ACCESS" \
  -H 'content-type: application/json' "$API/users/$USER_ID/role" -d '{"role":"ADMIN"}'

check_post "login del admin inicial" 200 auth/login "{\"email\":\"$AUTH_BOOTSTRAP_ADMIN_EMAIL\",\"password\":\"$AUTH_BOOTSTRAP_ADMIN_PASSWORD\"}"
ADMIN=$(echo "$BODY" | json "['accessToken']")
check "admin pasa al cliente a WAREHOUSE" 200 -X PATCH -H "authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' "$API/users/$USER_ID/role" -d '{"role":"WAREHOUSE"}'

echo "Rotación de refresh tokens"
check_post "refresh → par nuevo" 200 auth/refresh "{\"refreshToken\":\"$REFRESH\"}"
NEW_REFRESH=$(echo "$BODY" | json "['refreshToken']")
check_post "reutilizar el refresh viejo → 401 (posible robo)" 401 auth/refresh "{\"refreshToken\":\"$REFRESH\"}"
check_post "…y la sesión entera quedó revocada → 401" 401 auth/refresh "{\"refreshToken\":\"$NEW_REFRESH\"}"

echo "Fuerza bruta"
for i in 1 2 3 4; do
  check_post "login con clave incorrecta ($i) → 401" 401 auth/login "{\"email\":\"$EMAIL\",\"password\":\"Mala12345x\"}"
done
check_post "6.ª petición de login en un minuto → 429 (rate limit)" 429 auth/login "{\"email\":\"$EMAIL\",\"password\":\"Mala12345x\"}"

echo
if [[ $FAILS -eq 0 ]]; then echo "Todo OK"; else echo "$FAILS prueba(s) fallaron"; exit 1; fi
