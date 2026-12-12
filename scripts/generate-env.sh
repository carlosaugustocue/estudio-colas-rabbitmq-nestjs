#!/usr/bin/env bash
# Crea .env a partir de .env.example, cambiando cada "change-me" por una
# contraseña aleatoria distinta.
# Si .env ya existe, NO toca lo que hay: solo añade las variables nuevas de
# .env.example que falten (útil al pasar de una fase a otra).
set -euo pipefail

cd "$(dirname "$0")/.."

random_secret() {
  # 32 caracteres alfanuméricos (con al menos una mayúscula, una minúscula y un
  # número, para cumplir la política de contraseñas): seguros en URLs.
  local secret
  until [[ "${secret:-}" =~ [a-z] && "$secret" =~ [A-Z] && "$secret" =~ [0-9] ]]; do
    secret=$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32)
  done
  echo "$secret"
}

render_line() {
  local line="$1"
  if [[ "$line" == *=change-me ]]; then
    echo "${line%change-me}$(random_secret)"
  else
    echo "$line"
  fi
}

if [[ ! -f .env ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    render_line "$line"
  done < .env.example > .env
  chmod 600 .env
  echo ".env creado con contraseñas aleatorias (permisos 600)."
  exit 0
fi

added=0
while IFS= read -r line || [[ -n "$line" ]]; do
  [[ "$line" =~ ^([A-Z0-9_]+)= ]] || continue
  key="${BASH_REMATCH[1]}"
  if ! grep -q "^${key}=" .env; then
    render_line "$line" >> .env
    echo "  + ${key}"
    added=$((added + 1))
  fi
done < .env.example
echo "${added} variable(s) nueva(s) añadida(s) a .env."
