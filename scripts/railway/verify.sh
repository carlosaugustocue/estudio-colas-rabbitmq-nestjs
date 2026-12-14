#!/usr/bin/env bash
# Verifica el despliegue de Railway con una compra completa de punta a punta:
#   health → login admin → registro → libro con stock → carrito → pago con la
#   tarjeta de prueba → pedido CONFIRMED → correo de confirmación en Mailpit.
#
# Uso: ./scripts/railway/verify.sh <url-gateway> <url-simulador> <url-mailpit>
# Lee las credenciales de .env.railway (las crea deploy.sh) y nunca las imprime.
# Deja datos de prueba en la base: un libro y una clienta por ejecución.
set -euo pipefail

cd "$(dirname "$0")/../.."
[[ $# -eq 3 ]] || { sed -n '2,8p' "$0"; exit 1; }
API="${1%/}/api"
SIMULATOR="${2%/}"
MAILPIT="${3%/}/api/v1"
set -a; . ./.env.railway; set +a
MAILPIT_AUTH="$MAILPIT_UI_USER:$MAILPIT_UI_PASSWORD"
. scripts/lib/confirm-email.sh

RUN="$(date +%s)"
PASS='Lector2026xY'
FAILS=0
json() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }
ok()   { printf '  ✔ %s\n' "$1"; }
fail() { printf '  ✘ %s\n' "$1"; FAILS=$((FAILS + 1)); }

check() { # check <desc> <código esperado> <curl args...>
  local desc="$1" expected="$2"; shift 2
  local out code
  out=$(curl -s -w '\n%{http_code}' "$@")
  code="${out##*$'\n'}"
  BODY="${out%$'\n'*}"
  if [[ "$code" == "$expected" ]]; then ok "$desc → $code"; else fail "$desc: esperado $expected, llegó $code"; fi
}

eventually() { # eventually <desc> <segundos> <comando...>
  local desc="$1" secs="$2"; shift 2
  for _ in $(seq 1 "$secs"); do
    if "$@" >/dev/null 2>&1; then ok "$desc"; return 0; fi
    sleep 1
  done
  fail "$desc (no ocurrió en ${secs}s)"
  return 1
}

isbn() {
  python3 -c "
import random
d=[9,7,8]+[random.randint(0,9) for _ in range(9)]
d.append((10-sum(x*(1 if i%2==0 else 3) for i,x in enumerate(d))%10)%10)
print(''.join(map(str,d)))"
}

echo "1. Salud"
check "gateway /api/health" 200 "$API/health"

echo "2. Usuarios"
check "login del administrador inicial" 200 -X POST -H 'content-type: application/json' "$API/auth/login" \
  -d "{\"email\":\"$AUTH_BOOTSTRAP_ADMIN_EMAIL\",\"password\":\"$AUTH_BOOTSTRAP_ADMIN_PASSWORD\"}"
ADMIN=$(echo "$BODY" | json "d['accessToken']")
EMAIL="verifica.$RUN@libros.co"
check "registro de una clienta" 201 -X POST -H 'content-type: application/json' "$API/auth/register" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASS\",\"fullName\":\"Clienta de verificación\"}"
CUSTOMER=$(echo "$BODY" | json "d['accessToken']")
check "sin confirmar el email no se compra" 403 -X POST -H "authorization: Bearer $CUSTOMER" \
  -H 'content-type: application/json' "$API/orders/checkout" \
  -d "{\"payment\":{\"token\":\"tok_abcdefghijklmnop1234\"},\"addressId\":\"$(python3 -c 'import uuid;print(uuid.uuid4())')\"}"
CUSTOMER=$(confirmed_token "$EMAIL" "$PASS")
[[ -n "$CUSTOMER" ]] && ok "confirma el email con el enlace del correo de bienvenida" || fail "no se pudo confirmar el email"
check "un cliente no puede crear libros" 403 -X POST -H "authorization: Bearer $CUSTOMER" \
  -H 'content-type: application/json' "$API/books" -d '{}'

echo "3. Catálogo e inventario (por eventos)"
check "el admin crea un libro" 201 -X POST -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  "$API/books" -d "{\"isbn\":\"$(isbn)\",\"title\":\"Verificación $RUN\",\"authors\":[\"Autora\"],\"categories\":[\"novela\"],\"priceCents\":4500000}"
BOOK=$(echo "$BODY" | json "d['id']")
in_inventory() { [[ $(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $ADMIN" "$API/inventory/books/$BOOK") == 200 ]]; }
eventually "inventory registró el libro (evento book.created)" 20 in_inventory
check "entrada de 3 unidades" 201 -X POST -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  "$API/inventory/books/$BOOK/movements" \
  -d '{"warehouseCode":"BOG-01","movement":{"type":"RECEIPT","quantity":3,"reason":"Verificación del despliegue"}}'

echo "4. Compra"
add_to_cart() { [[ $(curl -s -o /dev/null -w '%{http_code}' -X PUT -H "authorization: Bearer $CUSTOMER" \
  -H 'content-type: application/json' "$API/cart/items/$BOOK" -d '{"quantity":1}') == 200 ]]; }
eventually "orders conoce el libro y lo agrega al carrito" 20 add_to_cart
check "tokenizar la tarjeta de prueba en el simulador" 201 -X POST -H 'content-type: application/json' \
  "$SIMULATOR/v1/tokens" -d '{"number":"4242424242424242","expMonth":12,"expYear":2030,"cvc":"123"}'
TOKEN=$(echo "$BODY" | json "d['id']")
check "guardar una dirección de envío" 201 -X POST -H "authorization: Bearer $CUSTOMER" \
  -H 'content-type: application/json' "$API/addresses" \
  -d '{"recipientName":"Lectora de Prueba","phone":"3001234567","line1":"Calle 10 # 20-30","city":"Medellín","department":"Antioquia"}'
ADDRESS=$(echo "$BODY" | json "d['id']")
check "checkout (no espera al pago)" 202 -X POST -H "authorization: Bearer $CUSTOMER" \
  -H 'content-type: application/json' "$API/orders/checkout" \
  -d "{\"payment\":{\"token\":\"$TOKEN\"},\"addressId\":\"$ADDRESS\"}"
ORDER=$(echo "$BODY" | json "d['id']")
confirmed() { [[ $(curl -s -H "authorization: Bearer $CUSTOMER" "$API/orders/$ORDER" | json "d['status']") == CONFIRMED ]]; }
eventually "el pedido llega a CONFIRMED (saga: reserva → cobro → confirmación)" 60 confirmed

echo "5. Notificaciones"
mail_arrived() {
  curl -s -u "$MAILPIT_UI_USER:$MAILPIT_UI_PASSWORD" "$MAILPIT/search?query=to:$EMAIL" \
    | json "d['messages_count']" | grep -q '^[2-9]'
}
eventually "correos de bienvenida y de pedido confirmado en Mailpit" 30 mail_arrived
check "el buzón exige contraseña" 401 "$MAILPIT/messages"

echo
if (( FAILS == 0 )); then echo "Despliegue verificado."; else echo "$FAILS comprobación(es) fallaron."; exit 1; fi
