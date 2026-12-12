#!/usr/bin/env bash
# Crea .env a partir de .env.example, cambiando cada "change-me" por una
# contraseña aleatoria distinta. No sobrescribe un .env existente.
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ -f .env ]]; then
  echo "Ya existe .env; bórralo primero si quieres regenerarlo." >&2
  exit 1
fi

random_secret() {
  # 32 caracteres alfanuméricos: seguros en URLs de conexión sin escapar
  openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32
}

while IFS= read -r line || [[ -n "$line" ]]; do
  if [[ "$line" == *=change-me ]]; then
    echo "${line%change-me}$(random_secret)"
  else
    echo "$line"
  fi
done < .env.example > .env

chmod 600 .env
echo ".env creado con contraseñas aleatorias (permisos 600)."
