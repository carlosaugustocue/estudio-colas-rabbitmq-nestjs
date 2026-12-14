#!/usr/bin/env bash
# Prueba de humo de la fase 8, bloque de cuenta, contra el sistema en marcha.
#
# Escenarios (los enlaces se sacan de los correos, en Mailpit):
#   - registro: el correo de bienvenida trae el enlace; sin confirmar no se compra
#   - reenviar: el enlace anterior deja de servir; el nuevo confirma; no sirve dos veces
#   - restablecer contraseña: 202 exista o no la cuenta (y solo la que existe recibe
#     correo), cierra las sesiones, el enlace es de un solo uso, aviso de cambio
#   - cambiar contraseña: pide la actual, cierra las otras sesiones, aviso de cambio
# Registra 1 usuario.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

API="http://localhost:${GATEWAY_PORT:-3000}/api"
MAILPIT="http://localhost:${MAILPIT_UI_PORT:-8025}/api/v1"
RUN="$(date +%s)"
PASS='Lector2026xY'
NEW_PASS='NuevaClave2026z'
LAST_PASS='OtraClave2026w'
EMAIL="cuenta.$RUN@libros.co"
FAILS=0

json() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }
ok()   { printf '  ✔ %s\n' "$1"; }
fail() { printf '  ✘ %s\n' "$1"; FAILS=$((FAILS + 1)); }
expect_eq() { if [[ "$2" == "$3" ]]; then ok "$1 ($2)"; else fail "$1: esperado $3, llegó $2"; fi; }

check() {
  local desc="$1" expected="$2"; shift 2
  local out code
  out=$(curl -s -w '\n%{http_code}' "$@")
  code="${out##*$'\n'}"
  BODY="${out%$'\n'*}"
  if [[ "$code" == "$expected" ]]; then
    printf '  ✔ %-66s %s\n' "$desc" "$code"
  else
    printf '  ✘ %-66s esperado %s, llegó %s: %s\n' "$desc" "$expected" "$code" "$BODY"
    FAILS=$((FAILS + 1))
  fi
}

wait_for() { # wait_for <segundos> <descripción> <comando…>
  local seconds="$1" desc="$2"; shift 2
  local start=$SECONDS
  while (( SECONDS - start < seconds )); do
    if "$@" >/dev/null 2>&1; then ok "$desc"; return 0; fi
    sleep 0.25
  done
  fail "$desc (no ocurrió en ${seconds}s)"
}

post() { curl -s -w '\n%{http_code}' -X POST -H 'content-type: application/json' "$@"; }

mail_count() { # mail_count <para> <texto del asunto>
  curl -s -G "$MAILPIT/search" --data-urlencode "query=to:\"$1\" subject:\"$2\"" | json "d['messages_count']"
}
mail_count_is() { [[ $(mail_count "$1" "$2") == "$3" ]]; }

link_token() { # link_token <para> <texto del asunto> → código del enlace del correo más nuevo
  local id
  id=$(curl -s -G "$MAILPIT/search" --data-urlencode "query=to:\"$1\" subject:\"$2\"" | json "d['messages'][0]['ID']")
  curl -s "$MAILPIT/message/$id" | python3 -c "import sys,json,re; print(re.search(r'token=([A-Za-z0-9_-]{43})', json.load(sys.stdin)['HTML']).group(1))"
}

login() { # login <contraseña> → deja la respuesta en BODY
  check "login con la contraseña ${2:-correcta}" "${3:-200}" -X POST -H 'content-type: application/json' \
    "$API/auth/login" -d "{\"email\":\"$EMAIL\",\"password\":\"$1\"}"
}

checkout_code() {
  curl -s -o /dev/null -w '%{http_code}' -X POST -H "authorization: Bearer $1" -H 'content-type: application/json' \
    "$API/orders/checkout" \
    -d "{\"payment\":{\"token\":\"tok_abcdefghijklmnop1234\"},\"addressId\":\"$(python3 -c 'import uuid;print(uuid.uuid4())')\"}"
}

echo "Registro: confirmar el email"
check "registro" 201 -X POST -H 'content-type: application/json' "$API/auth/register" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASS\",\"fullName\":\"Cuenta de Prueba\"}"
TOKEN=$(echo "$BODY" | json "d['accessToken']")
expect_eq "la cuenta nace sin confirmar" "$(echo "$BODY" | json "d['user']['emailVerified']")" False
check "sin confirmar el email no se compra → 403" 403 -X POST -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' "$API/orders/checkout" \
  -d "{\"payment\":{\"token\":\"tok_abcdefghijklmnop1234\"},\"addressId\":\"$(python3 -c 'import uuid;print(uuid.uuid4())')\"}"
expect_eq "y el error lo explica" "$(echo "$BODY" | json "'Confirma tu email' in d['message']")" True
wait_for 15 "el correo de bienvenida trae el enlace" mail_count_is "$EMAIL" "Bienvenido" 1
WELCOME_LINK=$(link_token "$EMAIL" "Bienvenido")
expect_eq "la bandeja no guarda el enlace" \
  "$(curl -s -H "authorization: Bearer $TOKEN" "$API/notifications" | json "'$WELCOME_LINK' in json.dumps(d)")" False

echo "Reenviar el enlace"
check "pedir otro enlace → 202" 202 -X POST -H "authorization: Bearer $TOKEN" "$API/auth/verify-email/resend"
wait_for 15 "llega el correo \"Confirma tu email\"" mail_count_is "$EMAIL" "Confirma tu email" 1
NEW_LINK=$(link_token "$EMAIL" "Confirma tu email")
check "el enlace anterior ya no sirve → 400" 400 -X POST -H 'content-type: application/json' \
  "$API/auth/verify-email" -d "{\"token\":\"$WELCOME_LINK\"}"
check "un código con formato inválido → 400" 400 -X POST -H 'content-type: application/json' \
  "$API/auth/verify-email" -d '{"token":"<script>"}'
check "el nuevo confirma el email" 200 -X POST -H 'content-type: application/json' \
  "$API/auth/verify-email" -d "{\"token\":\"$NEW_LINK\"}"
expect_eq "cuenta confirmada" "$(echo "$BODY" | json "d['emailVerified']")" True
check "el mismo enlace no sirve dos veces → 400" 400 -X POST -H 'content-type: application/json' \
  "$API/auth/verify-email" -d "{\"token\":\"$NEW_LINK\"}"
check "ya confirmada, no se reenvía → 409" 409 -X POST -H "authorization: Bearer $TOKEN" "$API/auth/verify-email/resend"
login "$PASS"
TOKEN=$(echo "$BODY" | json "d['accessToken']")
REFRESH=$(echo "$BODY" | json "d['refreshToken']")
expect_eq "con el token nuevo ya pasa el control (carrito vacío → 409, no 403)" "$(checkout_code "$TOKEN")" 409

echo "Restablecer la contraseña"
check "pedirlo para un email que no existe → 202" 202 -X POST -H 'content-type: application/json' \
  "$API/auth/password-reset" -d "{\"email\":\"nadie.$RUN@libros.co\"}"
NOBODY_BODY="$BODY"
check "pedirlo para la cuenta → 202" 202 -X POST -H 'content-type: application/json' \
  "$API/auth/password-reset" -d "{\"email\":\"$EMAIL\"}"
expect_eq "las dos respuestas son idénticas" "$([[ "$NOBODY_BODY" == "$BODY" ]] && echo iguales || echo distintas)" iguales
wait_for 15 "llega el correo \"Restablecer tu contraseña\"" mail_count_is "$EMAIL" "Restablecer" 1
expect_eq "al email inexistente no se le envía nada" "$(mail_count "nadie.$RUN@libros.co" "Restablecer")" 0
RESET_LINK=$(link_token "$EMAIL" "Restablecer")
check "contraseña nueva débil → 400" 400 -X POST -H 'content-type: application/json' \
  "$API/auth/password-reset/confirm" -d "{\"token\":\"$RESET_LINK\",\"newPassword\":\"corta\"}"
check "cambiarla con el enlace" 200 -X POST -H 'content-type: application/json' \
  "$API/auth/password-reset/confirm" -d "{\"token\":\"$RESET_LINK\",\"newPassword\":\"$NEW_PASS\"}"
check "el enlace no sirve dos veces → 400" 400 -X POST -H 'content-type: application/json' \
  "$API/auth/password-reset/confirm" -d "{\"token\":\"$RESET_LINK\",\"newPassword\":\"$LAST_PASS\"}"
check "las sesiones anteriores quedaron cerradas → 401" 401 -X POST -H 'content-type: application/json' \
  "$API/auth/refresh" -d "{\"refreshToken\":\"$REFRESH\"}"
login "$PASS" "vieja" 401
login "$NEW_PASS" "nueva"
TOKEN=$(echo "$BODY" | json "d['accessToken']")
OTHER_DEVICE=$(echo "$BODY" | json "d['refreshToken']")
wait_for 15 "correo \"Tu contraseña cambió\"" mail_count_is "$EMAIL" "contraseña cambió" 1

echo "Cambiar la contraseña con la sesión iniciada"
check "con la actual equivocada → 403" 403 -X POST -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  "$API/auth/password" -d "{\"currentPassword\":\"$PASS\",\"newPassword\":\"$LAST_PASS\"}"
check "con la actual correcta → sesión nueva" 200 -X POST -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  "$API/auth/password" -d "{\"currentPassword\":\"$NEW_PASS\",\"newPassword\":\"$LAST_PASS\"}"
NEW_REFRESH=$(echo "$BODY" | json "d['refreshToken']")
check "la sesión del otro dispositivo quedó cerrada → 401" 401 -X POST -H 'content-type: application/json' \
  "$API/auth/refresh" -d "{\"refreshToken\":\"$OTHER_DEVICE\"}"
check "la sesión nueva sigue viva" 200 -X POST -H 'content-type: application/json' \
  "$API/auth/refresh" -d "{\"refreshToken\":\"$NEW_REFRESH\"}"
wait_for 15 "segundo correo \"Tu contraseña cambió\"" mail_count_is "$EMAIL" "contraseña cambió" 2

echo
if (( FAILS == 0 )); then echo "Todo OK"; else echo "$FAILS comprobación(es) fallaron"; exit 1; fi
