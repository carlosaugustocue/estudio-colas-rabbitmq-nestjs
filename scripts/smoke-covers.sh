#!/usr/bin/env bash
# Prueba de humo de la fase 8, bloque de portadas, contra el sistema en marcha.
#
# Escenarios:
#   - pedir la URL firmada: solo admin; solo JPG/PNG/WebP de hasta 2 MB
#   - subir: el almacenamiento rechaza otro tamaño; el original no es público
#   - confirmar: portada en WebP, en dos tamaños, sin metadatos (la foto de
#     prueba trae GPS y cámara) y enderezada; caché de un año
#   - coreografía: book.updated lleva la miniatura al carrito (orders)
#   - un archivo que no es imagen se rechaza; reemplazar y quitar borran los archivos
# No registra usuarios: usa el admin inicial.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

API="http://localhost:${GATEWAY_PORT:-3000}/api"
STORAGE="http://localhost:${COVERS_S3_PORT:-8333}/$COVERS_S3_BUCKET"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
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

status_of() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
size_of() { wc -c <"$1" | tr -d ' '; }

random_isbn() {
  python3 -c "
import random
d=[9,7,8]+[random.randint(0,9) for _ in range(9)]
d.append((10-sum(x*(1 if i%2==0 else 3) for i,x in enumerate(d))%10)%10)
print(''.join(map(str,d)))"
}

# Foto "de teléfono": 800 × 400 px girada (orientación 6), con GPS y cámara en el EXIF.
node --input-type=module -e "
import sharp from 'sharp';
await sharp({ create: { width: 800, height: 400, channels: 3, background: '#8a3b12' } })
  .jpeg().withMetadata({ orientation: 6 })
  .withExif({ IFD0: { Make: 'TelefonoDePrueba', Model: 'Modelo X' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '4/1 36/1 0/1' } })
  .toFile('$WORK/foto.jpg');
"
printf 'esto no es una imagen, es texto con extensión .jpg' >"$WORK/falsa.jpg"

# image_info <archivo> → "formato ancho×alto exif=si|no"
image_info() {
  node --input-type=module -e "
import sharp from 'sharp';
const m = await sharp('$1').metadata();
console.log(m.format + ' ' + m.width + 'x' + m.height + ' exif=' + (m.exif ? 'si' : 'no'));
"
}

# request_upload <tipo> <bytes> → deja la respuesta en BODY
request_upload() {
  check "${3:-URL firmada para subir ($1, $2 bytes)}" "${4:-201}" -X POST -H "authorization: Bearer $ADMIN" \
    -H 'content-type: application/json' "$API/books/$BOOK/cover/upload" \
    -d "{\"contentType\":\"$1\",\"contentLength\":$2}"
}

# put_file <archivo> <tipo> → código HTTP del almacenamiento
put_file() {
  local url
  url=$(echo "$BODY" | json "d['url']")
  status_of -X PUT -H "content-type: $2" --data-binary "@$1" "$url"
}

version() { curl -s -H "authorization: Bearer $ADMIN" "$API/admin/books/$BOOK" | json "d['version']"; }

attach() { # attach <uploadId> <versión> <código esperado> <descripción>
  check "$4" "$3" -X PUT -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
    "$API/books/$BOOK/cover" -d "{\"uploadId\":\"$1\",\"version\":$2}"
}

echo "Preparación"
check "login del admin" 200 -X POST -H 'content-type: application/json' "$API/auth/login" \
  -d "{\"email\":\"$AUTH_BOOTSTRAP_ADMIN_EMAIL\",\"password\":\"$AUTH_BOOTSTRAP_ADMIN_PASSWORD\"}"
ADMIN=$(echo "$BODY" | json "d['accessToken']")
check "el admin crea un libro" 201 -X POST -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  "$API/books" -d "{\"isbn\":\"$(random_isbn)\",\"title\":\"El libro de la portada\",\"authors\":[\"Autora\"],\"categories\":[\"novela\"],\"priceCents\":5000000}"
BOOK=$(echo "$BODY" | json "d['id']")
expect_eq "nace sin portada" "$(echo "$BODY" | json "d['cover']")" None

echo "Pedir la URL firmada"
check "sin sesión → 401" 401 -X POST -H 'content-type: application/json' \
  "$API/books/$BOOK/cover/upload" -d '{"contentType":"image/jpeg","contentLength":100}'
request_upload image/gif 100 "GIF no se admite → 400" 400
request_upload image/jpeg 3145728 "más de 2 MB → 400" 400
PHOTO_SIZE=$(size_of "$WORK/foto.jpg")
request_upload image/jpeg "$PHOTO_SIZE"
UPLOAD_ID=$(echo "$BODY" | json "d['uploadId']")
expect_eq "es un PUT" "$(echo "$BODY" | json "d['method']")" PUT

echo "Subir el original directo al almacenamiento"
cp "$WORK/foto.jpg" "$WORK/foto-mas-grande.jpg" && printf 'X' >>"$WORK/foto-mas-grande.jpg"
expect_eq "con un byte de más, el almacenamiento lo rechaza" "$(put_file "$WORK/foto-mas-grande.jpg" image/jpeg)" 403
expect_eq "con otro tipo, lo rechaza" "$(put_file "$WORK/foto.jpg" text/html)" 403
expect_eq "con el tamaño y tipo firmados, lo acepta" "$(put_file "$WORK/foto.jpg" image/jpeg)" 200
expect_eq "el original (con GPS) no es público" "$(status_of "$STORAGE/uploads/$BOOK/$UPLOAD_ID")" 403
expect_eq "y nadie puede escribir sin firma en covers/" \
  "$(status_of -X PUT --data-binary 'x' "$STORAGE/covers/$BOOK/intruso.html")" 403

echo "Confirmar: procesar y publicar"
attach "$UPLOAD_ID" 999 409 "con una versión vieja → 409"
attach "$UPLOAD_ID" "$(version)" 200 "confirmar la portada"
THUMB=$(echo "$BODY" | json "d['cover']['thumbUrl']")
DETAIL=$(echo "$BODY" | json "d['cover']['detailUrl']")
attach "$UPLOAD_ID" 1 200 "confirmar dos veces la misma subida no es error"
curl -s -D "$WORK/headers.txt" -o "$WORK/detalle.webp" "$DETAIL"
curl -s -o "$WORK/miniatura.webp" "$THUMB"
expect_eq "la portada es pública" "$(head -1 "$WORK/headers.txt" | awk '{print $2}')" 200
expect_eq "con caché de un año" "$(grep -ci 'cache-control:.*immutable' "$WORK/headers.txt")" 1
expect_eq "detalle: WebP, enderezado (vertical) y sin EXIF" "$(image_info "$WORK/detalle.webp")" "webp 400x800 exif=no"
expect_eq "miniatura: 200 px de ancho, sin EXIF" "$(image_info "$WORK/miniatura.webp")" "webp 200x400 exif=no"
expect_eq "ni rastro del GPS ni de la cámara en los archivos" \
  "$(cat "$WORK/detalle.webp" "$WORK/miniatura.webp" | grep -ac 'TelefonoDePrueba' || true)" 0
check "la ficha pública del libro trae la portada" 200 "$API/books/$BOOK"
expect_eq "con la miniatura" "$(echo "$BODY" | json "d['cover']['thumbUrl']")" "$THUMB"

echo "Coreografía: orders se entera por book.updated"
cart_has_cover() {
  curl -s -o /dev/null -X PUT -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
    "$API/cart/items/$BOOK" -d '{"quantity":1}'
  [[ $(curl -s -H "authorization: Bearer $ADMIN" "$API/cart" |
    json "next((l['coverUrl'] for l in d['items'] if l['bookId'] == '$BOOK'), None)") == "$THUMB" ]]
}
wait_for 20 "el carrito muestra la miniatura de la portada" cart_has_cover
curl -s -o /dev/null -X PUT -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  "$API/cart/items/$BOOK" -d '{"quantity":0}'

echo "Un archivo que no es imagen"
request_upload image/jpeg "$(size_of "$WORK/falsa.jpg")" "URL firmada para un texto disfrazado de JPG"
FAKE_ID=$(echo "$BODY" | json "d['uploadId']")
expect_eq "el almacenamiento lo acepta (no mira el contenido)" "$(put_file "$WORK/falsa.jpg" image/jpeg)" 200
attach "$FAKE_ID" "$(version)" 400 "catalog lo rechaza al confirmar → 400"
expect_eq "explica que no es una imagen" "$(echo "$BODY" | json "'no es una imagen' in d['message']")" True
check "la portada anterior sigue" 200 "$API/books/$BOOK"
expect_eq "sin cambios" "$(echo "$BODY" | json "d['cover']['thumbUrl']")" "$THUMB"
attach "$(python3 -c 'import uuid;print(uuid.uuid4())')" "$(version)" 400 "confirmar algo que nunca se subió → 400"

echo "Reemplazar y quitar"
request_upload image/jpeg "$PHOTO_SIZE" "URL firmada para una portada nueva"
SECOND_ID=$(echo "$BODY" | json "d['uploadId']")
expect_eq "subir la nueva" "$(put_file "$WORK/foto.jpg" image/jpeg)" 200
attach "$SECOND_ID" "$(version)" 200 "reemplazar la portada"
NEW_THUMB=$(echo "$BODY" | json "d['cover']['thumbUrl']")
expect_eq "la miniatura nueva es otra URL" "$([[ "$NEW_THUMB" != "$THUMB" ]] && echo distinta)" distinta
expect_eq "los archivos de la anterior se borraron" "$(status_of "$THUMB")" 404
check "quitar la portada" 200 -X DELETE -H "authorization: Bearer $ADMIN" "$API/books/$BOOK/cover?version=$(version)"
expect_eq "el libro queda sin portada" "$(echo "$BODY" | json "d['cover']")" None
expect_eq "y sus archivos se borraron" "$(status_of "$NEW_THUMB")" 404

echo
if (( FAILS == 0 )); then echo "Todo OK"; else echo "$FAILS comprobación(es) fallaron"; exit 1; fi
