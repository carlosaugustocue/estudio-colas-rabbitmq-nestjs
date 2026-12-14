#!/usr/bin/env bash
# Prueba de humo de la fase 4 (fallos de pago y resiliencia) contra los
# servicios en marcha: api-gateway, auth, catalog, inventory, orders, payments
# y el simulador de la pasarela.
#
# Arranca orders y payments con plazos cortos para no esperar 15 minutos:
#   ORDERS_PAYMENT_TIMEOUT_SECONDS=60 PAYMENTS_RECONCILE_AFTER_SECONDS=10
#
# Escenarios (cada uno con su tarjeta de prueba):
#   4000 0000 0000 0119 → la pasarela falla 2 veces → reintentos con espera → CONFIRMED
#   4000 0000 0000 0077 → el webhook se pierde      → la conciliación lo rescata
#   4242 4242 4242 4242 → cancelar ya pagado        → devolución + unidades a bodega
#   4000 0000 0000 5126 → la devolución falla       → queda anotado para revisión
#   4000 0000 0000 9995 → la pasarela no responde   → el plazo vence (EXPIRED) y se libera
#   (mensaje corrupto)                              → DLQ, visible y reenviable por el admin
# Tarda unos 3 minutos. Registra 1 usuario.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

API="http://localhost:${GATEWAY_PORT:-3000}/api"
GATEWAY="${PAYMENT_GATEWAY_URL}"
MGMT="http://localhost:${RABBITMQ_MANAGEMENT_PORT:-15672}/api"
VHOST="${RABBITMQ_VHOST}"
RUN="$(date +%s)"
PASS='Lector2026xY'
FAILS=0
. scripts/lib/confirm-email.sh

json() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }
new_address() { # new_address <token> [ciudad] → id de una dirección de envío nueva
  curl -s -X POST -H "authorization: Bearer $1" -H 'content-type: application/json' "$API/addresses" \
    -d "{\"recipientName\":\"Lectora de Prueba\",\"phone\":\"3001234567\",\"line1\":\"Calle 10 # 20-30\",\"city\":\"${2:-Medellín}\",\"department\":\"Antioquia\"}" \
    | json "d['id']"
}
mgmt() { curl -s -u "${RABBITMQ_ADMIN_USER}:${RABBITMQ_ADMIN_PASSWORD}" -H 'content-type: application/json' "$@"; }
sql() { # sql <servicio> <consulta>
  local upper; upper=$(echo "$1" | tr '[:lower:]' '[:upper:]')
  local var="${upper}_DB_PASSWORD"
  docker compose exec -T -e PGPASSWORD="${!var}" postgres \
    psql -h localhost -U "$1_svc" -d "$1_db" -tAc "$2" 2>&1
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

# wait_for <segundos> <descripción> <comando…>
wait_for() {
  local seconds="$1" desc="$2"; shift 2
  local start=$SECONDS
  while (( SECONDS - start < seconds )); do
    if "$@" >/dev/null 2>&1; then ok "$desc (${SECONDS}s → $((SECONDS - start))s)"; return 0; fi
    sleep 1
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

tokenize() {
  curl -s -X POST -H 'content-type: application/json' "$GATEWAY/v1/tokens" \
    -d "{\"number\":\"$1\",\"expMonth\":12,\"expYear\":2030,\"cvc\":\"123\"}" | json "d['id']"
}

order_status() { curl -s -H "authorization: Bearer $CUSTOMER" "$API/orders/$1" | json "d['status']"; }
status_is() { [[ $(order_status "$1") == "$2" ]]; }
payment_status() { sql payments "select status from payments where order_id='$1'"; }
payment_is() { [[ $(payment_status "$1") == "$2" ]]; }
reservation_is() { [[ $(sql inventory "select status from reservations where order_id='$1'") == "$2" ]]; }
available() { curl -s -H "authorization: Bearer $ADMIN" "$API/inventory/books/$BOOK" | json "d['totalAvailable']"; }
available_is() { [[ $(available) == "$1" ]]; }

# buy <cantidad> <tarjeta> → deja el id del pedido en LAST_ORDER
buy() {
  curl -s -X PUT -H "authorization: Bearer $CUSTOMER" -H 'content-type: application/json' \
    "$API/cart/items/$BOOK" -d "{\"quantity\":$1}" >/dev/null
  check "checkout con la tarjeta …${2: -4} → 202" 202 \
    -X POST -H "authorization: Bearer $CUSTOMER" -H 'content-type: application/json' \
    "$API/orders/checkout" -d "{\"payment\":{\"token\":\"$(tokenize "$2")\"},\"addressId\":\"$ADDRESS\"}"
  LAST_ORDER=$(echo "$BODY" | json "d['id']")
}

cancel() { # cancel <pedido> <código esperado> <descripción>
  check "$3" "$2" -X POST -H "authorization: Bearer $CUSTOMER" "$API/orders/$1/cancel"
}

echo "Preparación"
check "login del admin" 200 -X POST -H 'content-type: application/json' "$API/auth/login" \
  -d "{\"email\":\"$AUTH_BOOTSTRAP_ADMIN_EMAIL\",\"password\":\"$AUTH_BOOTSTRAP_ADMIN_PASSWORD\"}"
ADMIN=$(echo "$BODY" | json "d['accessToken']")
check "registro de una clienta" 201 -X POST -H 'content-type: application/json' "$API/auth/register" \
  -d "{\"email\":\"fallos.$RUN@libros.co\",\"password\":\"$PASS\",\"fullName\":\"Clienta de pruebas\"}"
CUSTOMER=$(confirmed_token "fallos.$RUN@libros.co" "$PASS")
ADDRESS=$(new_address "$CUSTOMER")

BOOK=$(auth_post "$ADMIN" "$API/books" \
  "{\"isbn\":\"$(random_isbn)\",\"title\":\"Crónica de un pago anunciado $RUN\",\"authors\":[\"Autora de prueba\"],\"categories\":[\"novela\"],\"priceCents\":3000000}" \
  | json "d['id']")
in_inventory() { [[ $(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $ADMIN" "$API/inventory/books/$BOOK") == 200 ]]; }
wait_for 10 "inventory registró el libro" in_inventory
auth_post "$ADMIN" "$API/inventory/books/$BOOK/movements" \
  '{"warehouseCode":"BOG-01","movement":{"type":"RECEIPT","quantity":20,"reason":"Compra a la editorial"}}' >/dev/null
in_orders() { [[ $(sql orders "select count(*) from books where book_id='$BOOK'") == 1 ]]; }
wait_for 10 "orders tiene su copia del libro" in_orders
INITIAL=$(available)
expect_eq "stock inicial disponible" "$INITIAL" 20

echo "Configuración de pago para el navegador (pública, sin secretos)"
check "GET /payments/config sin sesión" 200 "$API/payments/config"
expect_eq "pasarela activa" "$(echo "$BODY" | json "d['provider']")" simulator
if echo "$BODY" | grep -qiE 'secret|private|prv_|sk_'; then fail "la configuración expone algo secreto"; else ok "no expone llaves privadas ni secretos"; fi

echo "1. La pasarela falla dos veces (500): reintentos con espera creciente"
buy 1 4000000000000119
FLAKY=$LAST_ORDER
wait_for 30 "el pedido llega a CONFIRMED tras los reintentos" status_is "$FLAKY" CONFIRMED
expect_eq "un solo cobro aprobado" "$(sql payments "select count(*) from payments where order_id='$FLAKY' and status='SUCCEEDED'")" 1
retry_queue() { [[ $(mgmt "$MGMT/queues/$VHOST/payments.commands.retry.1s" | json "d.get('name','')") == payments.commands.retry.1s ]]; }
wait_for 2 "existe la cola de espera payments.commands.retry.1s" retry_queue

echo "2. El webhook se pierde: la conciliación pregunta a la pasarela"
buy 1 4000000000000077
LOST=$LAST_ORDER
sleep 3
expect_eq "sin webhook, el pago sigue PROCESSING" "$(payment_status "$LOST")" PROCESSING
wait_for 55 "la conciliación lo confirma (CONFIRMED)" status_is "$LOST" CONFIRMED
expect_eq "pago SUCCEEDED" "$(payment_status "$LOST")" SUCCEEDED

echo "3. Cancelar un pedido ya pagado: devolución del dinero y unidades a bodega"
buy 2 4242424242424242
PAID=$LAST_ORDER
wait_for 20 "pedido pagado (CONFIRMED)" status_is "$PAID" CONFIRMED
BEFORE=$(available)
cancel "$PAID" 200 "cancelar el pedido pagado → 200"
expect_eq "estado inmediato" "$(echo "$BODY" | json "d['status']")" CANCELLED
wait_for 20 "el pago queda REFUNDED (webhook refund.succeeded)" payment_is "$PAID" REFUNDED
wait_for 10 "la reserva pasa a RETURNED" reservation_is "$PAID" RETURNED
wait_for 10 "las 2 unidades vuelven a estar disponibles" available_is $((BEFORE + 2))
expect_eq "un movimiento RETURN de +2 en el kardex" \
  "$(sql inventory "select coalesce(sum(quantity),0) from stock_movements where type='RETURN' and reason like '%$PAID%'")" 2
cancel "$PAID" 200 "cancelar otra vez responde igual (idempotente)"
sleep 2
expect_eq "y no se devuelve dos veces" "$(sql inventory "select count(*) from stock_movements where type='RETURN' and reason like '%$PAID%'")" 1
expect_eq "en el historial: dinero devuelto" \
  "$(sql orders "select count(*) from order_history where order_id='$PAID' and note='Dinero devuelto al cliente'")" 1

echo "4. La devolución falla en la pasarela: queda anotado para revisión manual"
buy 1 4000000000005126
NOREFUND=$LAST_ORDER
wait_for 20 "pedido pagado (CONFIRMED)" status_is "$NOREFUND" CONFIRMED
cancel "$NOREFUND" 200 "cancelar → 200"
wait_for 20 "el pago queda REFUND_FAILED" payment_is "$NOREFUND" REFUND_FAILED
noted() { [[ $(sql orders "select count(*) from order_history where order_id='$NOREFUND' and note like 'La devolución falló%'") == 1 ]]; }
wait_for 10 "el historial del pedido lo registra" noted

echo "5. Cola de errores (DLQ): el admin ve los mensajes que fallaron y los reenvía"
DLQ=inventory.catalog-books.dlq
mgmt -X POST "$MGMT/exchanges/$VHOST/bookstore.events/publish" -d "{\"routing_key\":\"book.created\",\"payload\":\"{\\\"bookId\\\":\\\"no-es-un-uuid\\\"}\",\"payload_encoding\":\"string\",\"properties\":{\"message_id\":\"smoke-poison-$RUN\",\"app_id\":\"catalog\",\"content_type\":\"application/json\",\"delivery_mode\":2}}" >/dev/null
dlq_count() { mgmt "$MGMT/queues/$VHOST/$DLQ" | json "d.get('messages', 0)"; }
has_dead() { (( $(dlq_count) >= 1 )); }
wait_for 10 "el mensaje corrupto llegó a $DLQ" has_dead
check "un cliente no puede ver la DLQ → 403" 403 -H "authorization: Bearer $CUSTOMER" "$API/admin/dead-letters"
check "el admin lista las DLQ de todos los servicios" 200 -H "authorization: Bearer $ADMIN" "$API/admin/dead-letters"
LISTED=$(echo "$BODY" | json "[q['messages'] for s in d if s['service']=='inventory' for q in (s['queues'] or []) if q['queue']=='inventory.catalog-books'][0]")
if (( LISTED >= 1 )); then ok "inventory reporta $LISTED mensaje(s) en inventory.catalog-books"; else fail "la lista no muestra el mensaje"; fi
expect_eq "los cinco servicios respondieron" "$(echo "$BODY" | json "sum(1 for s in d if s['error'] is None)")" 5
check "reenviar a una cola ajena → 404" 404 -X POST -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  "$API/admin/dead-letters/inventory/replay" -d '{"queue":"orders.checkout-saga","limit":1}'
BEFORE_DLQ=$(dlq_count)
check "el admin reenvía 1 mensaje a su cola" 200 -X POST -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  "$API/admin/dead-letters/inventory/replay" -d '{"queue":"inventory.catalog-books","limit":1}'
expect_eq "reenviados" "$(echo "$BODY" | json "d['replayed']")" 1
back_in_dlq() { [[ $(dlq_count) == "$BEFORE_DLQ" ]]; }
wait_for 10 "sigue corrupto, así que vuelve a la DLQ (no se pierde)" back_in_dlq

echo "6. La pasarela no responde: el plazo de pago vence y se libera el stock"
BEFORE=$(available)
buy 1 4000000000009995
HANG=$LAST_ORDER
buy 1 4000000000009995
HANG_CANCEL=$LAST_ORDER
wait_for 10 "esperando el pago (PAYMENT_PENDING)" status_is "$HANG_CANCEL" PAYMENT_PENDING
cancel "$HANG_CANCEL" 200 "cancelar un pedido sin pagar → 200"
wait_for 10 "su reserva se libera (RELEASED)" reservation_is "$HANG_CANCEL" RELEASED
wait_for 75 "el otro vence sin pago (EXPIRED)" status_is "$HANG" EXPIRED
wait_for 10 "su reserva se libera (RELEASED)" reservation_is "$HANG" RELEASED
wait_for 10 "el stock disponible vuelve a ser el de antes" available_is "$BEFORE"
gave_up() { [[ $(sql payments "select status || ':' || coalesce(failure_code,'') from payments where order_id='$HANG'") == FAILED:gateway_unavailable ]]; }
wait_for 120 "payments se rinde tras 3 reintentos (FAILED gateway_unavailable)" gave_up
expect_eq "el pedido sigue EXPIRED (el fallo tardío no lo cambia)" "$(order_status "$HANG")" EXPIRED

echo
if (( FAILS == 0 )); then echo "Todo bien: el sistema resiste los fallos de pago."; else echo "$FAILS comprobación(es) fallaron."; exit 1; fi
