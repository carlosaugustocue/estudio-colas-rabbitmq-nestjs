#!/usr/bin/env bash
# Genera el par de llaves RSA para firmar los JWT (RS256).
#   - private.pem: SOLO la lee el servicio auth (firma).
#   - public.pem:  la lee el gateway (verifica). Puede compartirse.
# Quedan en secrets/jwt/, que está en .gitignore.
set -euo pipefail

cd "$(dirname "$0")/.."
DIR=secrets/jwt

if [[ -f "$DIR/private.pem" ]]; then
  echo "Ya existen llaves en $DIR; bórralas primero si quieres rotarlas." >&2
  exit 1
fi

mkdir -p "$DIR"
chmod 700 secrets "$DIR"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$DIR/private.pem" 2>/dev/null
openssl pkey -in "$DIR/private.pem" -pubout -out "$DIR/public.pem"
chmod 600 "$DIR/private.pem"
chmod 644 "$DIR/public.pem"
echo "Llaves JWT creadas en $DIR (RSA 3072)."
