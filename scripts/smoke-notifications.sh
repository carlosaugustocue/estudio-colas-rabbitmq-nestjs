#!/usr/bin/env bash
# Prueba de humo de la fase 6 (notificaciones push y correo) contra los
# servicios en marcha: api-gateway, auth, catalog, inventory, orders,
# promotions, payments, notifications y el simulador de la pasarela, más
# Mailpit (correo de pruebas).
#
# Escenarios:
#   - bienvenida: aviso en la bandeja y correo (con el nombre escapado en el HTML)
#   - WebSocket: sin token o con token falso se cierra (4401)
#   - compra: "pedido recibido" y "confirmado" llegan por push en vivo; correo de confirmación
#   - pago rechazado y cancelación: push y correo
#   - stock bajo: push a admin y bodega (no al cliente) y correo al buzón de operación
#   - bandeja: leídos por usuario, marcar todo, no se puede marcar lo ajeno
#   - Mailpit caído: el correo se reintenta y llega cuando vuelve
# Registra 3 usuarios.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

API="http://localhost:${GATEWAY_PORT:-3000}/api"
MAILPIT="http://localhost:${MAILPIT_UI_PORT:-8025}/api/v1"
GATEWAY="${PAYMENT_GATEWAY_URL}"
RUN="$(date +%s)"
PASS='Lector2026xY'
FAILS=0
. scripts/lib/confirm-email.sh
WORK="$(mktemp -d)"
LISTENERS=()

cleanup() {
  for pid in "${LISTENERS[@]}"; do kill "$pid" 2>/dev/null || true; done
  # Si la prueba se cortó con Mailpit detenido, se vuelve a arrancar.
  docker compose start mailpit >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

json() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }
new_address() { # new_address <token> [ciudad] → id de una dirección de envío nueva
  curl -s -X POST -H "authorization: Bearer $1" -H 'content-type: application/json' "$API/addresses" \
    -d "{\"recipientName\":\"Lectora de Prueba\",\"phone\":\"3001234567\",\"line1\":\"Calle 10 # 20-30\",\"city\":\"${2:-Medellín}\",\"department\":\"Antioquia\"}" \
    | json "d['id']"
}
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
    sleep 0.5
  done
  fail "$desc (no ocurrió en ${seconds}s)"
}

random_isbn() {
  python3 -c "
import random
d=[9,7,8]+[random.randint(0,9) for _ in range(9)]
d.append((10-sum(x*(1 if i%2==0 else 3) for i,x in enumerate(d))%10)%10)
print(''.join(map(str,d)))"
}

auth_post() { curl -s -X POST -H "authorization: Bearer $1" -H 'content-type: application/json' "$2" -d "$3"; }

register() { # register <email> <nombre> → access token
  curl -s -X POST -H 'content-type: application/json' "$API/auth/register" \
    -d "$(python3 -c 'import json,sys; print(json.dumps({"email":sys.argv[1],"password":sys.argv[2],"fullName":sys.argv[3]}))' "$1" "$PASS" "$2")" \
    | json "d['accessToken']"
}

login() {
  curl -s -X POST -H 'content-type: application/json' "$API/auth/login" \
    -d "{\"email\":\"$1\",\"password\":\"$2\"}" | json "d['accessToken']"
}

listen() { # listen <nombre> <token> <segundos>: deja un oyente de push escribiendo en $WORK/<nombre>.log
  ACCESS_TOKEN="$2" node scripts/push-listen.mjs - "$3" > "$WORK/$1.log" 2>&1 &
  LISTENERS+=("$!")
}

pushed() { grep -q "\"type\":\"$2\"" "$WORK/$1.log"; } # pushed <oyente> <tipo>
ready() { grep -q '"event":"ready"' "$WORK/$1.log"; }

# Correos en Mailpit para un destinatario cuyo asunto contiene un texto.
mail_count() { # mail_count <para> <texto del asunto>
  curl -s -G "$MAILPIT/search" --data-urlencode "query=to:\"$1\" subject:\"$2\"" | json "d['messages_count']"
}
mail_arrived() { [[ $(mail_count "$1" "$2") -ge 1 ]]; }

tokenize() {
  curl -s -X POST -H 'content-type: application/json' "$GATEWAY/v1/tokens" \
    -d "{\"number\":\"$1\",\"expMonth\":12,\"expYear\":2030,\"cvc\":\"123\"}" | json "d['id']"
}

buy() { # buy <token> <libro> <tarjeta> → id del pedido
  curl -s -X DELETE -H "authorization: Bearer $1" "$API/cart" >/dev/null
  curl -s -X PUT -H "authorization: Bearer $1" -H 'content-type: application/json' \
    "$API/cart/items/$2" -d '{"quantity":1}' >/dev/null
  local address; address=$(new_address "$1")
  auth_post "$1" "$API/orders/checkout" "{\"payment\":{\"token\":\"$(tokenize "$3")\"},\"addressId\":\"$address\"}" | json "d['id']"
}

notifications_of() { # notifications_of <token> [query]
  curl -s -H "authorization: Bearer $1" "$API/notifications${2:-}"
}

EMAIL_A="push.a.$RUN@libros.co"
EMAIL_B="push.b.$RUN@libros.co"
EMAIL_WH="push.bodega.$RUN@libros.co"

echo "Bienvenida"
A=$(register "$EMAIL_A" "Ana <b>Lectora</b>")
ok "registro de la clienta A"
wait_for 10 "correo de bienvenida en Mailpit" mail_arrived "$EMAIL_A" "Bienvenido"
MAIL_ID=$(curl -s -G "$MAILPIT/search" --data-urlencode "query=to:\"$EMAIL_A\"" | json "d['messages'][0]['ID']")
MAIL_HTML=$(curl -s "$MAILPIT/message/$MAIL_ID" | json "d['HTML']")
if grep -q '&lt;b&gt;Lectora&lt;/b&gt;' <<<"$MAIL_HTML" && ! grep -q '<b>Lectora</b>' <<<"$MAIL_HTML"; then
  ok "el nombre llega escapado en el HTML (sin inyección)"
else
  fail "el nombre no está escapado en el HTML del correo"
fi
welcome_listed() { [[ $(notifications_of "$A" | json "d['items'][0]['type']") == WELCOME ]]; }
wait_for 10 "aviso WELCOME en la bandeja" welcome_listed
A=$(confirmed_token "$EMAIL_A" "$PASS")
ok "la clienta A confirma su email con el enlace del correo de bienvenida"

echo "WebSocket: autenticación"
node scripts/push-listen.mjs "" 15 > "$WORK/anon.log" 2>&1 &
LISTENERS+=("$!")
ACCESS_TOKEN="no.es.un.jwt" node scripts/push-listen.mjs - 5 > "$WORK/fake.log" 2>&1 &
LISTENERS+=("$!")
closed_with() { grep -q "\"code\":$2" "$WORK/$1.log"; }
wait_for 5 "token falso → cierre 4401" closed_with fake 4401
wait_for 13 "sin enviar token en 10 s → cierre 4401" closed_with anon 4401

echo "Preparación"
ADMIN=$(login "$AUTH_BOOTSTRAP_ADMIN_EMAIL" "$AUTH_BOOTSTRAP_ADMIN_PASSWORD")
register "$EMAIL_B" "Beto" >/dev/null
B=$(confirmed_token "$EMAIL_B" "$PASS")
WH_TOKEN=$(register "$EMAIL_WH" "Bodega")
WH_ID=$(curl -s -H "authorization: Bearer $WH_TOKEN" "$API/auth/me" | json "d['id']")
curl -s -X PATCH -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  "$API/users/$WH_ID/role" -d '{"role":"WAREHOUSE"}' >/dev/null
WH=$(login "$EMAIL_WH" "$PASS")
ok "admin, cliente B y bodeguero listos"

create_book() { # create_book <título> <stock> → id
  local id
  id=$(auth_post "$ADMIN" "$API/books" \
    "{\"isbn\":\"$(random_isbn)\",\"title\":\"$1\",\"authors\":[\"Autora\"],\"categories\":[\"push-$RUN\"],\"priceCents\":4500000}" | json "d['id']")
  for _ in $(seq 1 25); do
    [[ $(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $ADMIN" "$API/inventory/books/$id") == 200 ]] && break
    sleep 0.2
  done
  auth_post "$ADMIN" "$API/inventory/books/$id/movements" \
    "{\"warehouseCode\":\"BOG-01\",\"movement\":{\"type\":\"RECEIPT\",\"quantity\":$2,\"reason\":\"Compra a la editorial\"}}" >/dev/null
  echo "$id"
}
BOOK=$(create_book "Avisos en vivo $RUN" 30)
SCARCE=$(create_book "Casi agotado $RUN" 10)
in_orders() { [[ $(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $A" -X PUT -H 'content-type: application/json' "$API/cart/items/$BOOK" -d '{"quantity":1}') == 200 ]]; }
wait_for 10 "orders conoce el libro" in_orders

listen a "$A" 90
listen b "$B" 90
listen admin "$ADMIN" 90
listen wh "$WH" 90
wait_for 5 "los cuatro oyentes de push autenticados" bash -c "grep -q ready '$WORK/a.log' && grep -q ready '$WORK/b.log' && grep -q ready '$WORK/admin.log' && grep -q ready '$WORK/wh.log'"

echo "Compra: push en vivo y correo"
ORDER_A=$(buy "$A" "$BOOK" 4242424242424242)
wait_for 15 "push ORDER_PLACED a la clienta A" pushed a ORDER_PLACED
wait_for 20 "push ORDER_CONFIRMED a la clienta A" pushed a ORDER_CONFIRMED
wait_for 10 "correo \"Pedido confirmado\"" mail_arrived "$EMAIL_A" "Pedido confirmado"
expect_eq "\"pedido recibido\" no manda correo" "$(mail_count "$EMAIL_A" "Recibimos")" 0
if pushed b ORDER_CONFIRMED; then fail "el cliente B recibió el aviso de A"; else ok "el cliente B no recibe los avisos de A"; fi

echo "Pago rechazado"
ORDER_B=$(buy "$B" "$BOOK" 4000000000000002)
wait_for 20 "push ORDER_PAYMENT_FAILED al cliente B" pushed b ORDER_PAYMENT_FAILED
wait_for 10 "correo \"No pudimos cobrar\"" mail_arrived "$EMAIL_B" "No pudimos cobrar"

echo "Cancelación de un pedido pagado"
check "la clienta A cancela su pedido" 200 -X POST -H "authorization: Bearer $A" "$API/orders/$ORDER_A/cancel"
wait_for 15 "push ORDER_CANCELLED" pushed a ORDER_CANCELLED
wait_for 10 "correo \"Pedido cancelado\"" mail_arrived "$EMAIL_A" "Pedido cancelado"

echo "Stock bajo (umbral 3)"
check "bodega da de baja 8 de 10" 201 -X POST -H "authorization: Bearer $WH" -H 'content-type: application/json' \
  "$API/inventory/books/$SCARCE/movements" -d '{"warehouseCode":"BOG-01","movement":{"type":"WRITE_OFF","quantity":8,"reason":"Daño por humedad"}}'
wait_for 15 "push STOCK_LOW al admin" pushed admin STOCK_LOW
wait_for 10 "push STOCK_LOW al bodeguero" pushed wh STOCK_LOW
if pushed a STOCK_LOW; then fail "un cliente recibió la alerta de stock"; else ok "los clientes no reciben alertas de stock"; fi
wait_for 10 "correo de stock bajo al buzón de operación" mail_arrived "$NOTIFICATIONS_OPS_EMAIL" "Casi agotado $RUN"

echo "Bandeja"
check "la clienta A ve su bandeja" 200 -H "authorization: Bearer $A" "$API/notifications"
expect_eq "avisos de A (bienvenida, recibido, confirmado, cancelado)" "$(echo "$BODY" | json "d['total']")" 4
expect_eq "sin leer" "$(echo "$BODY" | json "d['unreadCount']")" 4
FIRST=$(echo "$BODY" | json "d['items'][0]['id']")
check "marcar uno como leído" 200 -X POST -H "authorization: Bearer $A" "$API/notifications/$FIRST/read"
expect_eq "sin leer tras marcar uno" "$(notifications_of "$A" | json "d['unreadCount']")" 3
check "el cliente B no puede marcar un aviso de A → 404" 404 -X POST -H "authorization: Bearer $B" "$API/notifications/$FIRST/read"
check "solo no leídos" 200 -H "authorization: Bearer $A" "$API/notifications?unreadOnly=true"
expect_eq "no leídos listados" "$(echo "$BODY" | json "d['total']")" 3
check "marcar todo como leído" 200 -X POST -H "authorization: Bearer $A" "$API/notifications/read-all"
expect_eq "sin leer al final" "$(notifications_of "$A" | json "d['unreadCount']")" 0
STOCK_ALERT=$(notifications_of "$ADMIN" "?unreadOnly=true" | json "next(n['id'] for n in d['items'] if n['type']=='STOCK_LOW' and n['data'].get('bookId')=='$SCARCE')")
check "el admin marca la alerta de stock como leída" 200 -X POST -H "authorization: Bearer $ADMIN" "$API/notifications/$STOCK_ALERT/read"
still_unread_for_wh() { notifications_of "$WH" "?unreadOnly=true" | json "d['items']" | grep -q "$STOCK_ALERT"; }
if still_unread_for_wh; then ok "para el bodeguero sigue sin leer (leído es por usuario)"; else fail "la alerta quedó leída también para el bodeguero"; fi

echo "Correo con Mailpit caído: se reintenta"
docker compose stop mailpit >/dev/null 2>&1
ok "Mailpit detenido"
EMAIL_C="push.c.$RUN@libros.co"
register "$EMAIL_C" "Carla" >/dev/null
ok "registro de la clienta C mientras no hay servidor de correo"
sleep 3
docker compose start mailpit >/dev/null 2>&1
ok "Mailpit de vuelta"
wait_for 45 "el correo de bienvenida llega tras los reintentos" mail_arrived "$EMAIL_C" "Bienvenido"

echo
if (( FAILS == 0 )); then echo "Todo bien: los avisos llegan por push y correo de punta a punta."; else echo "$FAILS comprobación(es) fallaron."; exit 1; fi
