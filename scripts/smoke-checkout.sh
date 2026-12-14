#!/usr/bin/env bash
# Prueba de humo de la fase 3 (compra completa) contra los servicios en marcha:
# api-gateway, auth, catalog, inventory, orders, payments y el simulador de la
# pasarela de pagos.
#
# Escenarios (cada uno con su tarjeta de prueba):
#   4242 4242 4242 4242 → pago aprobado        → CONFIRMED, stock vendido
#   4000 0000 0000 0002 → fondos insuficientes → PAYMENT_FAILED, reserva liberada
#   4000 0000 0000 3220 → webhook duplicado    → se cobra y se anuncia una sola vez
#   (sin stock)                                → REJECTED, sin cobrar
# Ojo: registra 2 usuarios (límite: 5 registros por minuto por IP).
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

API="http://localhost:${GATEWAY_PORT:-3000}/api"
GATEWAY="${PAYMENT_GATEWAY_URL}"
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

wait_for() {
  local desc="$1"; shift
  for _ in $(seq 1 50); do
    if "$@" >/dev/null 2>&1; then ok "$desc"; return 0; fi
    sleep 0.2
  done
  fail "$desc (no ocurrió a tiempo)"
}

random_isbn() {
  python3 -c "
import random
d=[9,7,8]+[random.randint(0,9) for _ in range(9)]
d.append((10-sum(x*(1 if i%2==0 else 3) for i,x in enumerate(d))%10)%10)
print(''.join(map(str,d)))"
}

auth_post() { curl -s -X POST -H "authorization: Bearer $1" -H 'content-type: application/json' "$2" -d "$3"; }

# create_book <título> <precio> <unidades en BOG-01> → id
create_book() {
  local id
  id=$(auth_post "$ADMIN" "$API/books" \
    "{\"isbn\":\"$(random_isbn)\",\"title\":\"$1\",\"authors\":[\"Autora de prueba\"],\"categories\":[\"novela\"],\"priceCents\":$2}" \
    | json "d['id']")
  local registered=""
  for _ in $(seq 1 25); do
    [[ $(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $ADMIN" "$API/inventory/books/$id") == 200 ]] && registered=1 && break
    sleep 0.2
  done
  [[ -n "$registered" ]] || { echo "inventory no registró el libro $id" >&2; exit 1; }
  if (( $3 > 0 )); then
    auth_post "$ADMIN" "$API/inventory/books/$id/movements" \
      "{\"warehouseCode\":\"BOG-01\",\"movement\":{\"type\":\"RECEIPT\",\"quantity\":$3,\"reason\":\"Compra a la editorial\"}}" >/dev/null
  fi
  echo "$id"
}

# tokenize <número de tarjeta>: el "navegador" habla directo con la pasarela.
tokenize() {
  curl -s -X POST -H 'content-type: application/json' "$GATEWAY/v1/tokens" \
    -d "{\"number\":\"$1\",\"expMonth\":12,\"expYear\":2030,\"cvc\":\"123\"}" | json "d['id']"
}

order_status() { curl -s -H "authorization: Bearer $CUSTOMER" "$API/orders/$1" | json "d['status']"; }
status_is() { [[ $(order_status "$1") == "$2" ]]; }
available() { curl -s -H "authorization: Bearer $ADMIN" "$API/inventory/books/$1" | json "d['totalAvailable']"; }

# buy <bookId> <cantidad> <tarjeta> → id del pedido
buy() {
  curl -s -X PUT -H "authorization: Bearer $CUSTOMER" -H 'content-type: application/json' \
    "$API/cart/items/$1" -d "{\"quantity\":$2}" >/dev/null
  local token; token=$(tokenize "$3")
  check "checkout con la tarjeta …${3: -4} → 202 (la respuesta no espera al pago)" 202 \
    -X POST -H "authorization: Bearer $CUSTOMER" -H 'content-type: application/json' \
    "$API/orders/checkout" -d "{\"payment\":{\"token\":\"$token\"},\"addressId\":\"$ADDRESS\"}"
  expect_eq "el pedido nace PENDING" "$(echo "$BODY" | json "d['status']")" PENDING
  LAST_ORDER=$(echo "$BODY" | json "d['id']")
}

echo "Preparación: usuarios y libros"
check "login del admin" 200 -X POST -H 'content-type: application/json' "$API/auth/login" \
  -d "{\"email\":\"$AUTH_BOOTSTRAP_ADMIN_EMAIL\",\"password\":\"$AUTH_BOOTSTRAP_ADMIN_PASSWORD\"}"
ADMIN=$(echo "$BODY" | json "d['accessToken']")
check "registro de una clienta" 201 -X POST -H 'content-type: application/json' "$API/auth/register" \
  -d "{\"email\":\"lectora.$RUN@libros.co\",\"password\":\"$PASS\",\"fullName\":\"Lectora\"}"
CUSTOMER=$(confirmed_token "lectora.$RUN@libros.co" "$PASS")
ADDRESS=$(new_address "$CUSTOMER")
check "registro de otro cliente" 201 -X POST -H 'content-type: application/json' "$API/auth/register" \
  -d "{\"email\":\"otro.$RUN@libros.co\",\"password\":\"$PASS\",\"fullName\":\"Otro\"}"
OTHER=$(confirmed_token "otro.$RUN@libros.co" "$PASS")

BOOK=$(create_book "El amor en los tiempos de la cola $RUN" 4500000 5)
SCARCE=$(create_book "Edición limitada $RUN" 9900000 1)
ok "libros creados con stock (5 y 1 unidades)"

echo "Carrito (orders se enteró de los libros por los mismos eventos book.*)"
in_orders() { [[ $(sql orders "select count(*) from books where book_id in ('$BOOK','$SCARCE')") == 2 ]]; }
wait_for "orders tiene su copia de los dos libros (fan-out del mismo evento)" in_orders
check "agregar 2 unidades al carrito" 200 -X PUT -H "authorization: Bearer $CUSTOMER" -H 'content-type: application/json' \
  "$API/cart/items/$BOOK" -d '{"quantity":2}'
expect_eq "total del carrito = 2 × 45.000,00" "$(echo "$BODY" | json "d['totalCents']")" 9000000
check "cantidad 11 (máximo 10) → 400" 400 -X PUT -H "authorization: Bearer $CUSTOMER" -H 'content-type: application/json' \
  "$API/cart/items/$BOOK" -d '{"quantity":11}'
check "sin sesión no hay carrito → 401" 401 "$API/cart"
check "token de pago inventado con formato inválido → 400" 400 -X POST -H "authorization: Bearer $CUSTOMER" \
  -H 'content-type: application/json' "$API/orders/checkout" -d '{"payment":{"token":"4242424242424242"}}'
check "vaciar el carrito" 200 -X DELETE -H "authorization: Bearer $CUSTOMER" "$API/cart"
check "checkout con el carrito vacío → 409" 409 -X POST -H "authorization: Bearer $CUSTOMER" -H 'content-type: application/json' \
  "$API/orders/checkout" -d "{\"payment\":{\"token\":\"$(tokenize 4242424242424242)\"},\"addressId\":\"$ADDRESS\"}"

echo "Pasarela: la tarjeta nunca entra a nuestro sistema"
check "tarjeta con un dígito mal escrito (Luhn) → 400 en la pasarela" 400 -X POST -H 'content-type: application/json' \
  "$GATEWAY/v1/tokens" -d '{"number":"4242424242424241","expMonth":12,"expYear":2030,"cvc":"123"}'
check "cobrar sin la clave de API del comercio → 401" 401 -X POST -H 'content-type: application/json' \
  -H 'idempotency-key: prueba-sin-clave' "$GATEWAY/v1/charges" \
  -d '{"amountCents":100,"currency":"COP","token":"tok_x","metadata":{"paymentId":"00000000-0000-4000-8000-000000000000","orderId":"00000000-0000-4000-8000-000000000000"}}'

echo "Escenario 1 — tarjeta 4242: compra feliz"
BEFORE=$(available "$BOOK")
buy "$BOOK" 2 4242424242424242
HAPPY=$LAST_ORDER
wait_for "el pedido llega a CONFIRMED (inventory → payments → pasarela → webhook)" status_is "$HAPPY" CONFIRMED
check "detalle del pedido" 200 -H "authorization: Bearer $CUSTOMER" "$API/orders/$HAPPY"
expect_eq "historial de la saga" "$(echo "$BODY" | json "' → '.join(h['status'] for h in d['history'])")" \
  "PENDING → STOCK_RESERVED → PAYMENT_PENDING → CONFIRMED"
sold() { [[ $(sql inventory "select count(*) from stock_movements where type='SALE' and reason like '%$HAPPY%'") == 1 ]]; }
wait_for "inventory.commit: la venta quedó en el kardex como SALE" sold
expect_eq "disponible bajó en 2" "$(available "$BOOK")" $((BEFORE - 2))
expect_eq "reserva COMMITTED" "$(sql inventory "select status from reservations where order_id='$HAPPY'")" COMMITTED
expect_eq "pago SUCCEEDED en payments" "$(sql payments "select status from payments where order_id='$HAPPY'")" SUCCEEDED
expect_eq "el medio de pago se borró del pedido" "$(sql orders "select coalesce(payment_method::text,'(borrado)') from orders where id='$HAPPY'")" "(borrado)"
expect_eq "el carrito quedó vacío tras el checkout" "$(curl -s -H "authorization: Bearer $CUSTOMER" "$API/cart" | json "len(d['items'])")" 0
check "otro cliente no puede ver el pedido → 404" 404 -H "authorization: Bearer $OTHER" "$API/orders/$HAPPY"
check "el admin sí lo ve" 200 -H "authorization: Bearer $ADMIN" "$API/orders/$HAPPY"

echo "Escenario 2 — tarjeta 0002: fondos insuficientes (compensación)"
BEFORE=$(available "$BOOK")
buy "$BOOK" 1 4000000000000002
DECLINED=$LAST_ORDER
wait_for "el pedido termina en PAYMENT_FAILED" status_is "$DECLINED" PAYMENT_FAILED
expect_eq "motivo visible" "$(curl -s -H "authorization: Bearer $CUSTOMER" "$API/orders/$DECLINED" | json "d['failureReason']")" \
  "Pago rechazado (insufficient_funds)"
released() { [[ $(sql inventory "select status from reservations where order_id='$DECLINED'") == RELEASED ]]; }
wait_for "inventory.release: la reserva se liberó" released
expect_eq "el disponible volvió a quedar igual" "$(available "$BOOK")" "$BEFORE"
expect_eq "sin venta en el kardex" "$(sql inventory "select count(*) from stock_movements where reason like '%$DECLINED%'")" 0

echo "Escenario 3 — sin stock: rechazo antes de cobrar"
buy "$SCARCE" 3 4242424242424242
NOSTOCK=$LAST_ORDER
wait_for "el pedido termina en REJECTED" status_is "$NOSTOCK" REJECTED
expect_eq "payments nunca recibió el cobro" "$(sql payments "select count(*) from payments where order_id='$NOSTOCK'")" 0
expect_eq "la única unidad sigue disponible" "$(available "$SCARCE")" 1

echo "Escenario 4 — tarjeta 3220: la pasarela envía el webhook dos veces"
buy "$BOOK" 1 4000000000003220
DUP=$LAST_ORDER
wait_for "el pedido llega a CONFIRMED" status_is "$DUP" CONFIRMED
sleep 1.5 # deja llegar el segundo webhook
PAYMENT_ID=$(sql payments "select id from payments where order_id='$DUP'")
expect_eq "un solo pago para el pedido" "$(sql payments "select count(*) from payments where order_id='$DUP'")" 1
expect_eq "CONFIRMED aparece una sola vez en el historial" \
  "$(sql orders "select count(*) from order_history where order_id='$DUP' and status='CONFIRMED'")" 1
expect_eq "una sola venta en el kardex" "$(sql inventory "select count(*) from stock_movements where type='SALE' and reason like '%$DUP%'")" 1
ok "pago $PAYMENT_ID"

echo "Webhooks falsos"
FAKE="{\"id\":\"evt_falso_$RUN\",\"type\":\"charge.succeeded\",\"created\":$RUN,\"data\":{\"id\":\"ch_falso\",\"status\":\"succeeded\",\"amountCents\":100,\"currency\":\"COP\",\"failureCode\":null,\"metadata\":{\"paymentId\":\"$PAYMENT_ID\",\"orderId\":\"$DUP\"}}}"
check "webhook sin firma → 401" 401 -X POST -H 'content-type: application/json' \
  "http://localhost:${PAYMENTS_PORT}/webhooks/simulator" -d "$FAKE"
BAD_SIG="t=$RUN,v1=$(printf '%s' "$FAKE" | openssl dgst -sha256 -hmac 'clave-equivocada-123456' -r | cut -d' ' -f1)"
check "webhook firmado con otra clave → 401" 401 -X POST -H 'content-type: application/json' \
  -H "x-gateway-signature: $BAD_SIG" "http://localhost:${PAYMENTS_PORT}/webhooks/simulator" -d "$FAKE"
OLD=$((RUN - 600))
OLD_SIG="t=$OLD,v1=$(printf '%s' "$OLD.$FAKE" | openssl dgst -sha256 -hmac "$PAYMENT_WEBHOOK_SECRET" -r | cut -d' ' -f1)"
check "webhook auténtico pero de hace 10 min (replay) → 401" 401 -X POST -H 'content-type: application/json' \
  -H "x-gateway-signature: $OLD_SIG" "http://localhost:${PAYMENTS_PORT}/webhooks/simulator" -d "$FAKE"

echo "Listado"
check "la clienta lista sus pedidos" 200 -H "authorization: Bearer $CUSTOMER" "$API/orders"
expect_eq "ve sus 4 pedidos" "$(echo "$BODY" | json "d['total']")" 4

echo
if (( FAILS == 0 )); then echo "Todo bien: la compra funciona de punta a punta."; else echo "$FAILS comprobación(es) fallaron."; exit 1; fi
