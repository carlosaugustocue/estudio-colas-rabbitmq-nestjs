#!/usr/bin/env bash
# Prueba de humo de la fase 8, bloque de envíos, contra el sistema en marcha.
#
# Escenarios:
#   - libreta de direcciones: crear, editar, ver solo las propias, validación
#   - el carrito suma el envío según la ciudad (LOCAL en Bogotá, NACIONAL fuera)
#   - checkout sin dirección → 400; con una ajena → 404
#   - el pedido cobra libros + envío y copia la dirección
#   - envío gratis "desde X" (promoción automática) descuenta el envío
#   - bodega: cola de despacho, preparar → despachar con guía → entregar
#   - un cliente no despacha; un pedido despachado ya no se cancela
#   - avisos: push "va en camino" y correos con la guía y de entrega
# Registra 2 usuarios.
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
EMAIL_C="envios.$RUN@libros.co"
EMAIL_WH="bodega.envios.$RUN@libros.co"
PRICE=4500000
LOCAL="${SHIPPING_LOCAL_CENTS:-800000}"
NATIONAL="${SHIPPING_NATIONAL_CENTS:-1500000}"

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

address_body() { # address_body <ciudad>
  echo "{\"recipientName\":\"Lectora de Prueba\",\"phone\":\"3001234567\",\"line1\":\"Calle 10 # 20-30\",\"city\":\"$1\",\"department\":\"Cundinamarca\"}"
}

tokenize() {
  curl -s -X POST -H 'content-type: application/json' "$GATEWAY/v1/tokens" \
    -d "{\"number\":\"$1\",\"expMonth\":12,\"expYear\":2030,\"cvc\":\"123\"}" | json "d['id']"
}

set_cart() { # set_cart <libro> <cantidad>
  curl -s -X DELETE -H "authorization: Bearer $C" "$API/cart" >/dev/null
  curl -s -o /dev/null -w '%{http_code}' -X PUT -H "authorization: Bearer $C" -H 'content-type: application/json' \
    "$API/cart/items/$1" -d "{\"quantity\":$2}"
}

checkout() { # checkout <dirección> → deja el pedido en BODY
  check "checkout con envío a la dirección elegida → 202" 202 -X POST -H "authorization: Bearer $C" \
    -H 'content-type: application/json' "$API/orders/checkout" \
    -d "{\"payment\":{\"token\":\"$(tokenize 4242424242424242)\"},\"addressId\":\"$1\"}"
}

status_of() { curl -s -H "authorization: Bearer $C" "$API/orders/$1" | json "d['status']"; }
status_is() { [[ $(status_of "$1") == "$2" ]]; }

mail_count() { # mail_count <para> <texto del asunto>
  curl -s -G "$MAILPIT/search" --data-urlencode "query=to:\"$1\" subject:\"$2\"" | json "d['messages_count']"
}
mail_arrived() { [[ $(mail_count "$1" "$2") -ge 1 ]]; }
mail_body_has() { # mail_body_has <para> <texto del asunto> <texto del cuerpo>
  local id
  id=$(curl -s -G "$MAILPIT/search" --data-urlencode "query=to:\"$1\" subject:\"$2\"" | json "d['messages'][0]['ID']")
  curl -s "$MAILPIT/message/$id" | json "d['HTML']" | grep -q "$3"
}

inbox_has() { # inbox_has <tipo>
  curl -s -H "authorization: Bearer $C" "$API/notifications?pageSize=50" | json "' '.join(n['type'] for n in d['items'])" | grep -qw "$1"
}

echo "Preparación"
ADMIN=$(login "$AUTH_BOOTSTRAP_ADMIN_EMAIL" "$AUTH_BOOTSTRAP_ADMIN_PASSWORD")
register "$EMAIL_C" "Clara" >/dev/null
C=$(confirmed_token "$EMAIL_C" "$PASS")
WH_TOKEN=$(register "$EMAIL_WH" "Bodega")
WH_ID=$(curl -s -H "authorization: Bearer $WH_TOKEN" "$API/auth/me" | json "d['id']")
curl -s -X PATCH -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  "$API/users/$WH_ID/role" -d '{"role":"WAREHOUSE"}' >/dev/null
WH=$(login "$EMAIL_WH" "$PASS")
ok "admin, clienta y bodeguero listos"

BOOK=$(auth_post "$ADMIN" "$API/books" \
  "{\"isbn\":\"$(random_isbn)\",\"title\":\"Envíos $RUN\",\"authors\":[\"Autora\"],\"categories\":[\"envios-$RUN\"],\"priceCents\":$PRICE}" | json "d['id']")
stock_ready() { [[ $(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $ADMIN" "$API/inventory/books/$BOOK") == 200 ]]; }
wait_for 10 "inventory conoce el libro" stock_ready
auth_post "$ADMIN" "$API/inventory/books/$BOOK/movements" \
  "{\"warehouseCode\":\"BOG-01\",\"movement\":{\"type\":\"RECEIPT\",\"quantity\":20,\"reason\":\"Compra a la editorial\"}}" >/dev/null
in_orders() { [[ $(set_cart "$BOOK" 1) == 200 ]]; }
wait_for 10 "orders conoce el libro" in_orders

echo "Libreta de direcciones"
check "guardar una dirección en Bogotá" 201 -X POST -H "authorization: Bearer $C" -H 'content-type: application/json' \
  "$API/addresses" -d "$(address_body 'Bogotá D.C.')"
BOG=$(echo "$BODY" | json "d['id']")
check "guardar otra en Medellín" 201 -X POST -H "authorization: Bearer $C" -H 'content-type: application/json' \
  "$API/addresses" -d "$(address_body 'Medellín')"
MED=$(echo "$BODY" | json "d['id']")
check "teléfono inválido → 400" 400 -X POST -H "authorization: Bearer $C" -H 'content-type: application/json' \
  "$API/addresses" -d '{"recipientName":"X Y","phone":"abc","line1":"Calle 1","city":"Cali","department":"Valle"}'
check "listar mis direcciones" 200 -H "authorization: Bearer $C" "$API/addresses"
expect_eq "son dos" "$(echo "$BODY" | json "len(d)")" 2
check "bodega no ve ni edita la dirección de la clienta → 404" 404 -X PUT -H "authorization: Bearer $WH" \
  -H 'content-type: application/json' "$API/addresses/$MED" -d "$(address_body 'Cali')"
check "editar la de Medellín" 200 -X PUT -H "authorization: Bearer $C" -H 'content-type: application/json' \
  "$API/addresses/$MED" -d "$(address_body 'Medellín')"

echo "Costo de envío en el carrito"
set_cart "$BOOK" 1 >/dev/null
check "carrito sin dirección" 200 -H "authorization: Bearer $C" "$API/cart"
expect_eq "sin dirección no hay envío" "$(echo "$BODY" | json "d['shippingCents']")" None
check "carrito con dirección en Bogotá" 200 -H "authorization: Bearer $C" "$API/cart?addressId=$BOG"
expect_eq "envío LOCAL" "$(echo "$BODY" | json "'%s/%s' % (d['shippingCents'], d['totalCents'])")" "$LOCAL/$((PRICE + LOCAL))"
check "carrito con dirección en Medellín" 200 -H "authorization: Bearer $C" "$API/cart?addressId=$MED"
expect_eq "envío NACIONAL" "$(echo "$BODY" | json "d['shippingCents']")" "$NATIONAL"

echo "Checkout"
check "sin dirección → 400" 400 -X POST -H "authorization: Bearer $C" -H 'content-type: application/json' \
  "$API/orders/checkout" -d "{\"payment\":{\"token\":\"$(tokenize 4242424242424242)\"}}"
check "con una dirección que no es suya → 404" 404 -X POST -H "authorization: Bearer $C" -H 'content-type: application/json' \
  "$API/orders/checkout" -d "{\"payment\":{\"token\":\"$(tokenize 4242424242424242)\"},\"addressId\":\"$(python3 -c 'import uuid;print(uuid.uuid4())')\"}"
checkout "$MED"
ORDER=$(echo "$BODY" | json "d['id']")
expect_eq "cobra libros + envío nacional" "$(echo "$BODY" | json "'%s/%s/%s' % (d['subtotalCents'], d['shippingCents'], d['totalCents'])")" "$PRICE/$NATIONAL/$((PRICE + NATIONAL))"
expect_eq "copia la dirección y la zona" "$(echo "$BODY" | json "'%s/%s' % (d['shippingAddress']['city'], d['shippingZone'])")" "Medellín/NATIONAL"
wait_for 30 "pedido CONFIRMED" status_is "$ORDER" CONFIRMED

echo "Despacho"
check "un cliente no despacha → 403" 403 -X POST -H "authorization: Bearer $C" -H 'content-type: application/json' \
  "$API/admin/orders/$ORDER/ship" -d '{"carrier":"Servientrega","trackingNumber":"SV-123456"}'
check "bodega ve la cola de despacho (CONFIRMED)" 200 -H "authorization: Bearer $WH" "$API/orders?status=CONFIRMED&pageSize=50"
# La cola va en orden de llegada: el pedido recién confirmado está en la última página.
LAST_PAGE=$(echo "$BODY" | json "max(1, -(-d['total'] // 50))")
BODY=$(curl -s -H "authorization: Bearer $WH" "$API/orders?status=CONFIRMED&pageSize=50&page=$LAST_PAGE")
expect_eq "el pedido está en la cola" "$(echo "$BODY" | json "any(o['id']=='$ORDER' for o in d['items'])")" True
check "bodega no puede entregar lo que no despachó → 409" 409 -X POST -H "authorization: Bearer $WH" "$API/admin/orders/$ORDER/deliver"
check "bodega lo prepara" 200 -X POST -H "authorization: Bearer $WH" "$API/admin/orders/$ORDER/prepare"
expect_eq "estado" "$(echo "$BODY" | json "d['status']")" PREPARING
check "guía con caracteres raros → 400" 400 -X POST -H "authorization: Bearer $WH" -H 'content-type: application/json' \
  "$API/admin/orders/$ORDER/ship" -d '{"carrier":"Servientrega","trackingNumber":"<script>"}'
check "bodega lo despacha con guía" 200 -X POST -H "authorization: Bearer $WH" -H 'content-type: application/json' \
  "$API/admin/orders/$ORDER/ship" -d '{"carrier":"Servientrega","trackingNumber":"SV-123456"}'
expect_eq "la clienta ve transportadora y guía" \
  "$(curl -s -H "authorization: Bearer $C" "$API/orders/$ORDER" | json "'%s %s' % (d['shipment']['carrier'], d['shipment']['trackingNumber'])")" "Servientrega SV-123456"
check "despachado ya no se cancela → 409" 409 -X POST -H "authorization: Bearer $C" "$API/orders/$ORDER/cancel"
check "bodega no cancela pedidos → 403" 403 -X POST -H "authorization: Bearer $WH" "$API/orders/$ORDER/cancel"
check "bodega lo marca entregado" 200 -X POST -H "authorization: Bearer $WH" "$API/admin/orders/$ORDER/deliver"
expect_eq "estado final" "$(echo "$BODY" | json "d['status']")" DELIVERED

echo "Avisos"
wait_for 15 "aviso \"preparando\" en la bandeja" inbox_has ORDER_PREPARING
wait_for 15 "aviso \"va en camino\" en la bandeja" inbox_has ORDER_SHIPPED
wait_for 15 "correo \"Tu pedido va en camino\"" mail_arrived "$EMAIL_C" "va en camino"
wait_for 5 "el correo trae la guía" mail_body_has "$EMAIL_C" "va en camino" "SV-123456"
wait_for 15 "correo \"Pedido entregado\"" mail_arrived "$EMAIL_C" "Pedido entregado"
expect_eq "\"preparando\" no manda correo" "$(mail_count "$EMAIL_C" "alistando")" 0

echo "Envío gratis desde 40.000 (promoción automática)"
check "admin crea la promoción de envío gratis para esta categoría" 201 -X POST -H "authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' "$API/promotions" \
  -d "{\"name\":\"Envío gratis $RUN\",\"startsAt\":\"2020-01-01T00:00:00Z\",\"endsAt\":\"2099-01-01T00:00:00Z\",\"rule\":{\"kind\":\"FREE_SHIPPING\"},\"scope\":{\"categories\":[\"envios-$RUN\"]},\"minSubtotalCents\":4000000}"
PROMO=$(echo "$BODY" | json "d['id']")
free_in_cart() { [[ $(curl -s -H "authorization: Bearer $C" "$API/cart?addressId=$BOG" | json "d['shippingDiscountCents']") == "$LOCAL" ]]; }
set_cart "$BOOK" 1 >/dev/null
wait_for 10 "el carrito muestra el envío descontado" free_in_cart
checkout "$BOG"
FREE_ORDER=$(echo "$BODY" | json "d['id']")
expect_eq "envío / descuento de envío / total" \
  "$(echo "$BODY" | json "'%s/%s/%s' % (d['shippingCents'], d['shippingDiscountCents'], d['totalCents'])")" "$LOCAL/$LOCAL/$PRICE"
wait_for 30 "pedido con envío gratis CONFIRMED" status_is "$FREE_ORDER" CONFIRMED
check "admin desactiva la promoción" 200 -X POST -H "authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' "$API/promotions/$PROMO/active" -d '{"active":false}'

echo
if (( FAILS == 0 )); then echo "Todo OK"; else echo "$FAILS comprobación(es) fallaron"; exit 1; fi
