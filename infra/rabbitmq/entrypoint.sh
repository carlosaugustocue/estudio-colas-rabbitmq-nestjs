#!/bin/sh
# Arranca RabbitMQ y, en paralelo, lo configura con init.sh por su API local.
# Si la configuración falla, se detiene el broker: mejor un despliegue fallido
# y visible que servicios que no pueden conectarse.
set -eu

rm -f /tmp/bookstore-ready
(
  if RABBITMQ_HOST=127.0.0.1 RABBITMQ_MANAGEMENT_PORT=15672 sh /opt/bookstore/init.sh; then
    touch /tmp/bookstore-ready
  else
    echo "init.sh falló: deteniendo RabbitMQ" >&2
    kill -TERM 1
  fi
) &

exec docker-entrypoint.sh "$@"
