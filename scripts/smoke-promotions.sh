#!/usr/bin/env bash
# Prueba de humo de la fase 5 (promociones) contra los servicios en marcha:
# api-gateway, auth, catalog, inventory, orders, promotions, payments y el
# simulador de la pasarela.
#
# Las promociones que crea solo aplican a sus propios libros (no cambian los
# totales que esperan las otras pruebas) y se desactivan al terminar.
#
# Escenarios:
#   - el admin crea promociones; un cliente no puede
#   - automática por categoría + cupón acumulable → descuentos sumados
#   - "lleva 3, paga 2"
#   - el pedido se cobra con descuento y los usos quedan CONSUMED
#   - cupón de un uso por cliente: la segunda vez se rechaza
#   - cupón de un solo uso: pago fallido lo devuelve, cancelar un pedido pagado también
# Registra 2 usuarios.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

API="http://localhost:${GATEWAY_PORT:-3000}/api"
GATEWAY="${PAYMENT_GATEWAY_URL}"
RUN="$(date +%s)"
PASS='Lector2026xY'
FAILS=0
. scripts/lib/confirm-email.sh
CATEGORY="promo-$RUN"
WELCOME="BIEN$RUN"
LAST="ULTIMO$RUN"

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

create_book() { # create_book <título> <precio> <categoría> → id
  local id
  id=$(auth_post "$ADMIN" "$API/books" \
    "{\"isbn\":\"$(random_isbn)\",\"title\":\"$1\",\"authors\":[\"Autora de prueba\"],\"categories\":[\"$3\"],\"priceCents\":$2}" \
    | json "d['id']")
  for _ in $(seq 1 25); do
    [[ $(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $ADMIN" "$API/inventory/books/$id") == 200 ]] && break
    sleep 0.2
  done
  auth_post "$ADMIN" "$API/inventory/books/$id/movements" \
    '{"warehouseCode":"BOG-01","movement":{"type":"RECEIPT","quantity":30,"reason":"Compra a la editorial"}}' >/dev/null
  echo "$id"
}

tokenize() {
  curl -s -X POST -H 'content-type: application/json' "$GATEWAY/v1/tokens" \
    -d "{\"number\":\"$1\",\"expMonth\":12,\"expYear\":2030,\"cvc\":\"123\"}" | json "d['id']"
}

set_cart() { # set_cart <token> <bookId> <cantidad>: deja solo ese libro en el carrito
  curl -s -X DELETE -H "authorization: Bearer $1" "$API/cart" >/dev/null
  curl -s -X PUT -H "authorization: Bearer $1" -H 'content-type: application/json' \
    "$API/cart/items/$2" -d "{\"quantity\":$3}" >/dev/null
}

cart() { # cart <token> [cupón]
  local url="$API/cart"
  [[ -n "${2:-}" ]] && url="$url?coupon=$2"
  check "ver el carrito${2:+ con el cupón $2}" 200 -H "authorization: Bearer $1" "$url"
}

checkout() { # checkout <token> <tarjeta> <cupón|null> <código esperado>
  local coupon="null"
  [[ "$3" != null ]] && coupon="\"$3\""
  check "checkout${3/#null/} con la tarjeta …${2: -4} → $4" "$4" \
    -X POST -H "authorization: Bearer $1" -H 'content-type: application/json' \
    "$API/orders/checkout" -d "{\"payment\":{\"token\":\"$(tokenize "$2")\"},\"couponCode\":$coupon,\"addressId\":\"$(new_address "$1")\"}"
}

status_is() { [[ $(curl -s -H "authorization: Bearer $1" "$API/orders/$2" | json "d['status']") == "$3" ]]; }
uses_are() { [[ $(sql promotions "select string_agg(status::text, ',' order by status) from redemptions where order_id='$1'") == "$2" ]]; }

create_promotion() { # create_promotion <json> → id
  check "crear: $(echo "$1" | json "d['name']")" 201 -X POST -H "authorization: Bearer $ADMIN" \
    -H 'content-type: application/json' "$API/promotions" -d "$1"
}

WINDOW="\"startsAt\":\"2020-01-01T00:00:00Z\",\"endsAt\":\"2099-01-01T00:00:00Z\""

echo "Preparación"
check "login del admin" 200 -X POST -H 'content-type: application/json' "$API/auth/login" \
  -d "{\"email\":\"$AUTH_BOOTSTRAP_ADMIN_EMAIL\",\"password\":\"$AUTH_BOOTSTRAP_ADMIN_PASSWORD\"}"
ADMIN=$(echo "$BODY" | json "d['accessToken']")
check "registro de la clienta A" 201 -X POST -H 'content-type: application/json' "$API/auth/register" \
  -d "{\"email\":\"promo.a.$RUN@libros.co\",\"password\":\"$PASS\",\"fullName\":\"Clienta A\"}"
A=$(confirmed_token "promo.a.$RUN@libros.co" "$PASS")
check "registro del cliente B" 201 -X POST -H 'content-type: application/json' "$API/auth/register" \
  -d "{\"email\":\"promo.b.$RUN@libros.co\",\"password\":\"$PASS\",\"fullName\":\"Cliente B\"}"
B=$(confirmed_token "promo.b.$RUN@libros.co" "$PASS")

NOVEL=$(create_book "La promoción del amor $RUN" 5000000 "$CATEGORY")
OTHER=$(create_book "Tres por dos $RUN" 3000000 "otros-$RUN")
in_promotions() { [[ $(sql promotions "select count(*) from books where book_id in ('$NOVEL','$OTHER')") == 2 ]]; }
wait_for 10 "promotions guardó las categorías de los libros (evento book.created)" in_promotions
in_orders() { [[ $(sql orders "select count(*) from books where book_id in ('$NOVEL','$OTHER')") == 2 ]]; }
wait_for 10 "orders tiene los libros" in_orders
BOOKS="[\"$NOVEL\",\"$OTHER\"]"

echo "Administración de promociones"
check "un cliente no puede crear promociones → 403" 403 -X POST -H "authorization: Bearer $A" \
  -H 'content-type: application/json' "$API/promotions" \
  -d "{\"name\":\"Truco\",\"rule\":{\"kind\":\"PERCENT\",\"percent\":90},$WINDOW}"
create_promotion "{\"name\":\"20 % en $CATEGORY\",\"rule\":{\"kind\":\"PERCENT\",\"percent\":20},\"scope\":{\"categories\":[\"$CATEGORY\"]},\"stackable\":true,$WINDOW}"
P_CATEGORY=$(echo "$BODY" | json "d['id']")
create_promotion "{\"name\":\"Bienvenida 10.000\",\"code\":\"$WELCOME\",\"rule\":{\"kind\":\"FIXED_AMOUNT\",\"amountCents\":1000000},\"scope\":{\"bookIds\":$BOOKS},\"stackable\":true,\"maxUsesPerCustomer\":1,$WINDOW}"
P_WELCOME=$(echo "$BODY" | json "d['id']")
create_promotion "{\"name\":\"Lleva 3, paga 2\",\"rule\":{\"kind\":\"BUY_X_PAY_Y\",\"buy\":3,\"pay\":2},\"scope\":{\"bookIds\":[\"$OTHER\"]},\"stackable\":true,$WINDOW}"
P_3X2=$(echo "$BODY" | json "d['id']")
create_promotion "{\"name\":\"Mitad de precio, una sola vez\",\"code\":\"$LAST\",\"rule\":{\"kind\":\"PERCENT\",\"percent\":50},\"scope\":{\"bookIds\":$BOOKS},\"maxUses\":1,$WINDOW}"
P_LAST=$(echo "$BODY" | json "d['id']")
check "código repetido (en minúsculas) → 409" 409 -X POST -H "authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' "$API/promotions" \
  -d "{\"name\":\"Copia\",\"code\":\"$(echo "$WELCOME" | tr '[:upper:]' '[:lower:]')\",\"rule\":{\"kind\":\"PERCENT\",\"percent\":5},$WINDOW}"
check "\"lleva 2, paga 2\" no tiene sentido → 400" 400 -X POST -H "authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' "$API/promotions" \
  -d "{\"name\":\"Nada\",\"rule\":{\"kind\":\"BUY_X_PAY_Y\",\"buy\":2,\"pay\":2},$WINDOW}"

echo "Carrito con descuentos (2 novelas de 50.000 = 100.000)"
set_cart "$A" "$NOVEL" 2
cart "$A"
expect_eq "automática: 20 % por categoría" "$(echo "$BODY" | json "d['discountCents']")" 2000000
expect_eq "total" "$(echo "$BODY" | json "d['totalCents']")" 8000000
cart "$A" "$WELCOME"
expect_eq "con el cupón se acumulan: 20.000 + 10.000" "$(echo "$BODY" | json "d['discountCents']")" 3000000
expect_eq "estado del cupón" "$(echo "$BODY" | json "d['coupon']['status']")" APPLIED
cart "$A" "NOEXISTE$RUN"
expect_eq "cupón inexistente" "$(echo "$BODY" | json "d['coupon']['status']")" NOT_FOUND
expect_eq "y se mantiene la automática" "$(echo "$BODY" | json "d['discountCents']")" 2000000

echo "Lleva 3, paga 2 (3 libros de 30.000)"
set_cart "$B" "$OTHER" 3
cart "$B"
expect_eq "uno gratis" "$(echo "$BODY" | json "d['discountCents']")" 3000000

echo "Comprar con cupón: se cobra el total con descuento"
set_cart "$A" "$NOVEL" 2
checkout "$A" 4242424242424242 "$WELCOME" 202
ORDER_A=$(echo "$BODY" | json "d['id']")
expect_eq "el pedido guarda subtotal / descuento / envío nacional / total" \
  "$(echo "$BODY" | json "'%s/%s/%s/%s' % (d['subtotalCents'], d['discountCents'], d['shippingCents'], d['totalCents'])")" "10000000/3000000/1500000/8500000"
wait_for 20 "pedido CONFIRMED" status_is "$A" "$ORDER_A" CONFIRMED
expect_eq "payments cobró 85.000 (libros con descuento + envío)" "$(sql payments "select amount_cents from payments where order_id='$ORDER_A'")" 8500000
wait_for 10 "los dos usos pasan a CONSUMED (evento order.confirmed)" uses_are "$ORDER_A" CONSUMED,CONSUMED

echo "Cupón de un uso por cliente"
set_cart "$A" "$NOVEL" 1
cart "$A" "$WELCOME"
expect_eq "la clienta A ya lo usó" "$(echo "$BODY" | json "d['coupon']['status']")" EXHAUSTED
checkout "$A" 4242424242424242 "$WELCOME" 409
expect_eq "mensaje" "$(echo "$BODY" | json "d['message']")" "El cupón ya no tiene usos disponibles"
set_cart "$B" "$NOVEL" 1
cart "$B" "$WELCOME"
expect_eq "el cliente B sí puede usarlo" "$(echo "$BODY" | json "d['coupon']['status']")" APPLIED

echo "Cupón de un solo uso en total (50 %, no acumulable)"
cart "$B" "$LAST"
expect_eq "gana sobre la automática (25.000 contra 10.000)" "$(echo "$BODY" | json "d['discountCents']")" 2500000
checkout "$B" 4000000000000002 "$LAST" 202
ORDER_B=$(echo "$BODY" | json "d['id']")
wait_for 20 "el pago falla (PAYMENT_FAILED)" status_is "$B" "$ORDER_B" PAYMENT_FAILED
wait_for 10 "su uso se devuelve (RELEASED)" uses_are "$ORDER_B" RELEASED
set_cart "$A" "$NOVEL" 1
cart "$A" "$LAST"
expect_eq "el único uso vuelve a estar disponible" "$(echo "$BODY" | json "d['coupon']['status']")" APPLIED
checkout "$A" 4242424242424242 "$LAST" 202
ORDER_LAST=$(echo "$BODY" | json "d['id']")
wait_for 20 "pedido CONFIRMED" status_is "$A" "$ORDER_LAST" CONFIRMED
wait_for 10 "uso CONSUMED" uses_are "$ORDER_LAST" CONSUMED
set_cart "$B" "$NOVEL" 1 # su compra fallida vació el carrito
cart "$B" "$LAST"
expect_eq "para B ya está agotado" "$(echo "$BODY" | json "d['coupon']['status']")" EXHAUSTED
check "cancelar el pedido pagado" 200 -X POST -H "authorization: Bearer $A" "$API/orders/$ORDER_LAST/cancel"
wait_for 10 "el uso se devuelve también (RELEASED)" uses_are "$ORDER_LAST" RELEASED
cart "$B" "$LAST"
expect_eq "y B puede usarlo" "$(echo "$BODY" | json "d['coupon']['status']")" APPLIED

echo "Desactivar"
check "el admin desactiva la automática por categoría" 200 -X POST -H "authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' "$API/promotions/$P_CATEGORY/active" -d '{"active":false}'
cart "$B"
expect_eq "ya no aplica" "$(echo "$BODY" | json "d['discountCents']")" 0
check "el admin ve los usos de cada promoción" 200 -H "authorization: Bearer $ADMIN" "$API/promotions/$P_WELCOME"
expect_eq "Bienvenida: usos consumidos" "$(echo "$BODY" | json "d['uses']['consumed']")" 1

for id in "$P_WELCOME" "$P_3X2" "$P_LAST"; do
  auth_post "$ADMIN" "$API/promotions/$id/active" '{"active":false}' >/dev/null
done
curl -s -X DELETE -H "authorization: Bearer $A" "$API/cart" >/dev/null
curl -s -X DELETE -H "authorization: Bearer $B" "$API/cart" >/dev/null
ok "promociones de la prueba desactivadas y carritos vacíos"

echo
if (( FAILS == 0 )); then echo "Todo bien: las promociones funcionan de punta a punta."; else echo "$FAILS comprobación(es) fallaron."; exit 1; fi
