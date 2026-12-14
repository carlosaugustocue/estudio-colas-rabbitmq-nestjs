# Helper para los scripts de prueba: confirma el email de una cuenta recién
# registrada con el enlace del correo de bienvenida (en Mailpit), como haría
# la persona, y devuelve un access token nuevo, que ya dice "email verificado".
#
# Uso:  TOKEN=$(confirmed_token <email> <contraseña>)
# Necesita API (y opcionalmente MAILPIT y MAILPIT_AUTH="usuario:clave").

MAILPIT="${MAILPIT:-http://localhost:${MAILPIT_UI_PORT:-8025}/api/v1}"

# welcome_link_token <email> → el código del enlace "Confirmar mi email"
welcome_link_token() {
  local email="$1" id token
  local auth=()
  [[ -n "${MAILPIT_AUTH:-}" ]] && auth=(-u "$MAILPIT_AUTH")
  for _ in $(seq 1 60); do
    id=$(curl -s "${auth[@]}" -G "$MAILPIT/search" \
      --data-urlencode "query=to:\"$email\" subject:\"Bienvenido\"" |
      python3 -c "import sys,json; m=json.load(sys.stdin).get('messages') or []; print(m[0]['ID'] if m else '')")
    if [[ -n "$id" ]]; then
      token=$(curl -s "${auth[@]}" "$MAILPIT/message/$id" |
        python3 -c "import sys,json,re; m=re.search(r'token=([A-Za-z0-9_-]{43})', json.load(sys.stdin)['HTML']); print(m.group(1) if m else '')")
      [[ -n "$token" ]] && { echo "$token"; return 0; }
    fi
    sleep 0.25
  done
  echo "no llegó el correo de bienvenida a $email" >&2
  return 1
}

confirmed_token() {
  local email="$1" password="$2" token
  token=$(welcome_link_token "$email") || return 1
  curl -s -o /dev/null -X POST -H 'content-type: application/json' \
    "$API/auth/verify-email" -d "{\"token\":\"$token\"}"
  curl -s -X POST -H 'content-type: application/json' "$API/auth/login" \
    -d "{\"email\":\"$email\",\"password\":\"$password\"}" |
    python3 -c "import sys,json; print(json.load(sys.stdin)['accessToken'])"
}
