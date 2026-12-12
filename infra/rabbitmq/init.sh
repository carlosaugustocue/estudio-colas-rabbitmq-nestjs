#!/bin/sh
# Inicializa RabbitMQ por su API HTTP (idempotente: se puede correr varias veces).
#   - vhost "bookstore"
#   - exchanges compartidos (los servicios NO los declaran, solo los usan)
#   - un usuario por servicio con permisos mínimos:
#       configure: solo colas que empiecen por "<servicio>."
#       write:     publicar en exchanges "bookstore.*" y enlazar sus colas
#       read:      consumir sus colas y leer de los exchanges (necesario para bindings)
set -eu

API="http://${RABBITMQ_HOST}:${RABBITMQ_MANAGEMENT_PORT}/api"
AUTH="${RABBITMQ_ADMIN_USER}:${RABBITMQ_ADMIN_PASSWORD}"
VHOST="${RABBITMQ_VHOST}"

put() {
  # $1 = ruta, $2 = cuerpo JSON
  status=$(curl -s -o /tmp/resp -w '%{http_code}' -u "$AUTH" -X PUT \
    -H 'content-type: application/json' -d "$2" "${API}$1")
  case "$status" in
    2*) ;;
    *) echo "ERROR $status en PUT $1: $(cat /tmp/resp)" >&2; exit 1 ;;
  esac
}

echo "Esperando a RabbitMQ en ${API}..."
until curl -sf -u "$AUTH" "${API}/overview" >/dev/null; do sleep 2; done

echo "→ vhost ${VHOST}"
put "/vhosts/${VHOST}" '{"description":"Librería online","tracing":false}'
put "/permissions/${VHOST}/${RABBITMQ_ADMIN_USER}" '{"configure":".*","write":".*","read":".*"}'

echo "→ exchanges"
for spec in \
  "bookstore.events:topic" \
  "bookstore.commands:direct" \
  "bookstore.rpc:direct" \
  "bookstore.retry:direct" \
  "bookstore.dlx:direct" \
  "bookstore.delayed:direct"
do
  name="${spec%%:*}"
  type="${spec##*:}"
  put "/exchanges/${VHOST}/${name}" "{\"type\":\"${type}\",\"durable\":true,\"auto_delete\":false}"
  echo "   ${name} (${type})"
done

echo "→ usuarios por servicio"
for svc in gateway auth catalog inventory orders promotions payments notifications; do
  var="RABBITMQ_$(echo "$svc" | tr '[:lower:]' '[:upper:]')_PASSWORD"
  eval "password=\${${var}:-}"
  if [ -z "$password" ]; then
    echo "Falta la variable ${var}" >&2
    exit 1
  fi
  put "/users/${svc}" "{\"password\":\"${password}\",\"tags\":\"\"}"
  put "/permissions/${VHOST}/${svc}" "{
    \"configure\": \"^${svc}\\\\..*\",
    \"write\": \"^(bookstore\\\\..*|${svc}\\\\..*|amq\\\\.default)$\",
    \"read\": \"^(bookstore\\\\..*|${svc}\\\\..*|amq\\\\.rabbitmq\\\\.reply-to.*)$\"
  }"
  echo "   ${svc}"
done

echo "RabbitMQ listo."
