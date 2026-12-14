#!/usr/bin/env bash
# Prueba de humo de la fase 2 (catálogo e inventario) contra los servicios en
# marcha: api-gateway, auth, catalog e inventory.
# Usa la API de administración de RabbitMQ para "espiar" eventos y para
# inyectar mensajes duplicados, desordenados o corruptos.
# Ojo: registra 2 usuarios (límite: 5 registros por minuto por IP).
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

API="http://localhost:${GATEWAY_PORT:-3000}/api"
MGMT="http://localhost:${RABBITMQ_MANAGEMENT_PORT:-15672}/api"
VHOST="${RABBITMQ_VHOST}"
RUN="$(date +%s)"
PASS='Bodega2026xY'
FAILS=0

json() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }
mgmt() { curl -s -u "${RABBITMQ_ADMIN_USER}:${RABBITMQ_ADMIN_PASSWORD}" -H 'content-type: application/json' "$@"; }
inventory_sql() {
  docker compose exec -T -e PGPASSWORD="$INVENTORY_DB_PASSWORD" postgres \
    psql -h localhost -U inventory_svc -d inventory_db -tAc "$1" 2>&1
}

ok()   { printf '  ✔ %s\n' "$1"; }
fail() { printf '  ✘ %s\n' "$1"; FAILS=$((FAILS + 1)); }
expect_eq() { if [[ "$2" == "$3" ]]; then ok "$1 ($2)"; else fail "$1: esperado $3, llegó $2"; fi; }

# check <descripción> <código esperado> <curl args...>  → deja el cuerpo en $BODY
check() {
  local desc="$1" expected="$2"; shift 2
  local out code
  out=$(curl -s -w '\n%{http_code}' "$@")
  code="${out##*$'\n'}"
  BODY="${out%$'\n'*}"
  if [[ "$code" == "$expected" ]]; then
    printf '  ✔ %-64s %s\n' "$desc" "$code"
  else
    printf '  ✘ %-64s esperado %s, llegó %s: %s\n' "$desc" "$expected" "$code" "$BODY"
    FAILS=$((FAILS + 1))
  fi
}

# wait_for <descripción> <comando que debe terminar bien>: consistencia eventual.
# Espera hasta WAIT_SECONDS (5 por defecto) y sigue en cuanto se cumple.
wait_for() {
  local desc="$1"; shift
  for _ in $(seq 1 $(( ${WAIT_SECONDS:-5} * 5 ))); do
    if "$@" >/dev/null 2>&1; then ok "$desc"; return 0; fi
    sleep 0.2
  done
  fail "$desc (no ocurrió a tiempo)"
}

# Un ISBN-13 válido y distinto en cada ejecución.
random_isbn() {
  python3 -c "
import random
d=[9,7,8]+[random.randint(0,9) for _ in range(9)]
d.append((10-sum(x*(1 if i%2==0 else 3) for i,x in enumerate(d))%10)%10)
print(''.join(map(str,d)))"
}

# publish_raw <routing key> <message_id> <payload json>: publica como si fuera catalog
publish_raw() {
  local body
  body=$(python3 -c "
import json,sys
print(json.dumps({'routing_key':sys.argv[1],'payload':sys.argv[3],'payload_encoding':'string',
  'properties':{'message_id':sys.argv[2],'app_id':'catalog','content_type':'application/json','delivery_mode':2}}))" "$1" "$2" "$3")
  mgmt -X POST "$MGMT/exchanges/$VHOST/bookstore.events/publish" -d "$body" | json "d['routed']"
}

echo "Preparación: usuarios y una cola espía para stock.low"
check "login del admin" 200 -X POST -H 'content-type: application/json' "$API/auth/login" \
  -d "{\"email\":\"$AUTH_BOOTSTRAP_ADMIN_EMAIL\",\"password\":\"$AUTH_BOOTSTRAP_ADMIN_PASSWORD\"}"
ADMIN=$(echo "$BODY" | json "d['accessToken']")

check "registro de un cliente" 201 -X POST -H 'content-type: application/json' "$API/auth/register" \
  -d "{\"email\":\"cliente.$RUN@libros.co\",\"password\":\"$PASS\",\"fullName\":\"Cliente\"}"
CUSTOMER=$(echo "$BODY" | json "d['accessToken']")

check "registro del bodeguero" 201 -X POST -H 'content-type: application/json' "$API/auth/register" \
  -d "{\"email\":\"bodega.$RUN@libros.co\",\"password\":\"$PASS\",\"fullName\":\"Bodeguero\"}"
WH_ID=$(echo "$BODY" | json "d['user']['id']")
check "admin le da el rol WAREHOUSE" 200 -X PATCH -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' "$API/users/$WH_ID/role" -d '{"role":"WAREHOUSE"}'
check "el bodeguero vuelve a entrar (token con el rol nuevo)" 200 -X POST -H 'content-type: application/json' \
  "$API/auth/login" -d "{\"email\":\"bodega.$RUN@libros.co\",\"password\":\"$PASS\"}"
WAREHOUSE=$(echo "$BODY" | json "d['accessToken']")

SPY="smoke.stock-low.$RUN"
mgmt -X PUT "$MGMT/queues/$VHOST/$SPY" -d '{"durable":false,"auto_delete":false}' >/dev/null
mgmt -X POST "$MGMT/bindings/$VHOST/e/bookstore.events/q/$SPY" -d '{"routing_key":"stock.low"}' >/dev/null
ok "cola espía $SPY enlazada a stock.low"

echo "Catálogo"
ISBN=$(random_isbn)
TITLE="Crónica de una prueba $RUN"
BOOK="{\"isbn\":\"$ISBN\",\"title\":\"$TITLE\",\"authors\":[\"Gabriel García Márquez\"],\"categories\":[\"novela\"],\"priceCents\":4500000,\"publishedYear\":1981}"
check "un cliente no puede crear libros → 403" 403 -X POST -H "authorization: Bearer $CUSTOMER" -H 'content-type: application/json' "$API/books" -d "$BOOK"
check "ISBN con dígito de control malo → 400" 400 -X POST -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' "$API/books" \
  -d "{\"isbn\":\"9780307474720\",\"title\":\"X\",\"authors\":[\"Y\"],\"categories\":[\"novela\"],\"priceCents\":100}"
check "el admin crea el libro → 201" 201 -X POST -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' "$API/books" -d "$BOOK"
BOOK_ID=$(echo "$BODY" | json "d['id']")
expect_eq "versión inicial" "$(echo "$BODY" | json "d['version']")" 1
check "mismo ISBN otra vez → 409" 409 -X POST -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' "$API/books" -d "$BOOK"

echo "Evento book.created → inventory (consistencia eventual)"
stock_exists() { [[ $(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $WAREHOUSE" "$API/inventory/books/$BOOK_ID") == 200 ]]; }
wait_for "inventory registró el libro por el evento, sin que catalog lo llamara" stock_exists
check "ficha de stock: una por bodega, en 0" 200 -H "authorization: Bearer $WAREHOUSE" "$API/inventory/books/$BOOK_ID"
expect_eq "bodegas con ficha" "$(echo "$BODY" | json "len(d['warehouses'])")" 2

check "vista pública del libro (catálogo + disponibilidad)" 200 "$API/books/$BOOK_ID"
expect_eq "disponibilidad sin stock" "$(echo "$BODY" | json "d['availability']")" "{'available': 0, 'inStock': False}"
check "búsqueda pública por título" 200 "$API/books?q=$(python3 -c "import urllib.parse;print(urllib.parse.quote('prueba $RUN'))")"
expect_eq "resultados" "$(echo "$BODY" | json "d['total']")" 1

echo "Bloqueo optimista"
check "el admin cambia el precio con la versión 1 → 200" 200 -X PATCH -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' "$API/books/$BOOK_ID" \
  -d '{"version":1,"changes":{"priceCents":3900000}}'
expect_eq "versión tras el cambio" "$(echo "$BODY" | json "d['version']")" 2
check "otro admin guarda con la versión vieja → 409" 409 -X PATCH -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' "$API/books/$BOOK_ID" \
  -d '{"version":1,"changes":{"priceCents":9900000}}'

echo "Inventario"
check "un cliente no ve las bodegas → 403" 403 -H "authorization: Bearer $CUSTOMER" "$API/inventory/warehouses"
check "el bodeguero ve las bodegas" 200 -H "authorization: Bearer $WAREHOUSE" "$API/inventory/warehouses"
check "entrada de 5 unidades en BOG-01 → 201" 201 -X POST -H "authorization: Bearer $WAREHOUSE" -H 'content-type: application/json' "$API/inventory/books/$BOOK_ID/movements" \
  -d '{"warehouseCode":"BOG-01","movement":{"type":"RECEIPT","quantity":5,"reason":"Compra a la editorial"}}'
check "baja de 10 (solo hay 5) → 409" 409 -X POST -H "authorization: Bearer $WAREHOUSE" -H 'content-type: application/json' "$API/inventory/books/$BOOK_ID/movements" \
  -d '{"warehouseCode":"BOG-01","movement":{"type":"WRITE_OFF","quantity":10,"reason":"Inundación"}}'
check "baja sin motivo → 400" 400 -X POST -H "authorization: Bearer $WAREHOUSE" -H 'content-type: application/json' "$API/inventory/books/$BOOK_ID/movements" \
  -d '{"warehouseCode":"BOG-01","movement":{"type":"WRITE_OFF","quantity":1}}'

echo "Concurrencia: 8 bajas de 1 unidad al mismo tiempo con 5 en stock"
CODES=$(for _ in $(seq 1 8); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "authorization: Bearer $WAREHOUSE" -H 'content-type: application/json' "$API/inventory/books/$BOOK_ID/movements" \
    -d '{"warehouseCode":"BOG-01","movement":{"type":"WRITE_OFF","quantity":1,"reason":"Prueba de carrera"}}' &
done; wait)
expect_eq "bajas aceptadas" "$(grep -c 201 <<<"$CODES")" 5
expect_eq "bajas rechazadas por falta de stock" "$(grep -c 409 <<<"$CODES")" 3
check "stock final" 200 -H "authorization: Bearer $WAREHOUSE" "$API/inventory/books/$BOOK_ID"
expect_eq "disponible total (nunca negativo)" "$(echo "$BODY" | json "d['totalAvailable']")" 0
check "kardex del libro" 200 -H "authorization: Bearer $WAREHOUSE" "$API/inventory/books/$BOOK_ID/movements?pageSize=50"
expect_eq "movimientos en el kardex (1 entrada + 5 bajas)" "$(echo "$BODY" | json "d['total']")" 6
expect_eq "el kardex no se puede editar" \
  "$(inventory_sql "update stock_movements set quantity = 99 where book_id = '$BOOK_ID'" | grep -c 'solo inserción')" 1

spy_count() { mgmt "$MGMT/queues/$VHOST/$SPY" | json "d.get('messages', 0)"; }
stock_low_arrived() { [[ $(spy_count) -ge 1 ]]; }
# Sale por el Outbox de inventory (revisa su tabla cada 1 s): con el runner de CI
# cargado por las bajas simultáneas puede tardar más de 5 s.
WAIT_SECONDS=20 wait_for "llegó un evento stock.low al cruzar el umbral" stock_low_arrived
sleep 0.5
expect_eq "eventos stock.low (solo al cruzar, no en cada baja)" "$(spy_count)" 1

echo "Mensajes problemáticos inyectados en RabbitMQ"
DUP_BOOK=$(python3 -c "import uuid;print(uuid.uuid4())")
DUP_MSG="smoke-dup-$RUN"
SNAP="{\"bookId\":\"$DUP_BOOK\",\"isbn\":\"$(random_isbn)\",\"title\":\"Duplicado\",\"priceCents\":100,\"categories\":[\"novela\"],\"active\":true,\"version\":1,\"changedFields\":[]}"
publish_raw book.created "$DUP_MSG" "$SNAP" >/dev/null
publish_raw book.created "$DUP_MSG" "$SNAP" >/dev/null
processed() { [[ $(inventory_sql "select count(*) from processed_messages where message_id = '$DUP_MSG'") == 1 ]]; }
wait_for "mismo mensaje entregado dos veces" processed
sleep 0.5
expect_eq "veces que se aplicó (idempotencia)" \
  "$(inventory_sql "select count(*) from processed_messages where message_id = '$DUP_MSG'")" 1

OLD="{\"bookId\":\"$BOOK_ID\",\"isbn\":\"$ISBN\",\"title\":\"Título viejo\",\"priceCents\":4500000,\"categories\":[\"novela\"],\"active\":true,\"version\":1,\"changedFields\":[\"title\"]}"
publish_raw book.updated "smoke-stale-$RUN" "$OLD" >/dev/null
stale_seen() { [[ $(inventory_sql "select count(*) from processed_messages where message_id = 'smoke-stale-$RUN'") == 1 ]]; }
wait_for "evento viejo (versión 1) que llega tarde" stale_seen
expect_eq "título en inventory (el evento viejo no lo pisó)" \
  "$(inventory_sql "select title from books where book_id = '$BOOK_ID'")" "$TITLE"

DLQ="inventory.catalog-books.dlq"
dlq_count() { mgmt "$MGMT/queues/$VHOST/$DLQ" | json "d.get('messages', 0)"; }
BEFORE_DLQ=$(dlq_count)
publish_raw book.created "smoke-poison-$RUN" '{"bookId":"no-es-un-uuid"}' >/dev/null
dlq_grew() { [[ $(dlq_count) -gt $BEFORE_DLQ ]]; }
wait_for "mensaje corrupto → DLQ ($DLQ)" dlq_grew

echo "Desactivar el libro"
check "el admin desactiva el libro → 200" 200 -X PATCH -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' "$API/books/$BOOK_ID/status" -d '{"version":2,"active":false}'
check "el público ya no lo ve → 404" 404 "$API/books/$BOOK_ID"
check "el admin sí lo ve en /admin/books" 200 -H "authorization: Bearer $ADMIN" "$API/admin/books/$BOOK_ID"
not_sellable() { [[ $(inventory_sql "select sellable from books where book_id = '$BOOK_ID'") == f ]]; }
wait_for "book.deactivated → inventory lo marca como no vendible" not_sellable

mgmt -X DELETE "$MGMT/queues/$VHOST/$SPY" >/dev/null
echo
if [[ $FAILS -eq 0 ]]; then echo "Todo bien ✔"; else echo "$FAILS comprobación(es) fallaron ✘"; exit 1; fi
