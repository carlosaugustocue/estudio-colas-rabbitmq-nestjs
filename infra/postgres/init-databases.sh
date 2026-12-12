#!/bin/bash
# Lo ejecuta la imagen oficial de Postgres solo la primera vez que arranca
# (cuando el volumen está vacío). Crea, por cada servicio:
#   - un rol <servicio>_svc con su propia contraseña
#   - una base <servicio>_db de la que ese rol es dueño
# y le quita a PUBLIC el permiso de conectarse, para que ningún servicio
# pueda entrar a la base de otro.
set -euo pipefail

for svc in auth catalog inventory orders promotions payments notifications; do
  var="$(echo "$svc" | tr '[:lower:]' '[:upper:]')_DB_PASSWORD"
  password="${!var:-}"
  if [[ -z "$password" ]]; then
    echo "Falta la variable ${var}" >&2
    exit 1
  fi

  echo "→ ${svc}_db / ${svc}_svc"
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
    -v role="${svc}_svc" -v db="${svc}_db" -v pw="$password" <<'SQL'
CREATE ROLE :"role" LOGIN PASSWORD :'pw';
CREATE DATABASE :"db" OWNER :"role";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
SQL
done
