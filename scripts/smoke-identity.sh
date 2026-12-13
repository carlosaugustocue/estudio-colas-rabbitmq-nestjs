#!/usr/bin/env bash
# Prueba de humo de la identidad firmada (fase 7) contra los servicios en marcha.
# Simula un servicio comprometido: se conecta a RabbitMQ con el usuario de
# orders (que puede publicar en bookstore.rpc) y pide a catalog crear un libro
# "como ADMIN". Sin el access token del admin, firmado por auth, catalog debe
# responder FORBIDDEN antes de llegar a su lógica.
# Ojo: registra 1 usuario (límite: 5 registros por minuto por IP).
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

API="http://localhost:${GATEWAY_PORT:-3000}/api"
RUN="$(date +%s)"
PASS='Identidad2026xY'
FAILS=0

json() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }
ok()   { printf '  ✔ %s\n' "$1"; }
fail() { printf '  ✘ %s\n' "$1"; FAILS=$((FAILS + 1)); }
expect_eq() { if [[ "$2" == "$3" ]]; then ok "$1 ($2)"; else fail "$1: esperado $3, llegó $2"; fi; }

# rpc_as_orders <actor-json> [token] → código de error de la respuesta (o "ok")
# Publica directo en bookstore.rpc con las credenciales de orders, como lo
# haría un servicio comprometido, y espera la respuesta por direct reply-to.
rpc_as_orders() {
  ACTOR="$1" TOKEN="${2:-}" node -e '
    const amqp = require("amqplib");
    (async () => {
      const url = `amqp://orders:${encodeURIComponent(process.env.RABBITMQ_ORDERS_PASSWORD)}@localhost:${process.env.RABBITMQ_PORT}/${encodeURIComponent(process.env.RABBITMQ_VHOST)}`;
      const conn = await amqp.connect(url);
      const ch = await conn.createChannel();
      const reply = new Promise((resolve) => {
        ch.consume("amq.rabbitmq.reply-to", (m) => resolve(JSON.parse(m.content.toString())), { noAck: true });
      });
      const headers = process.env.TOKEN ? { "x-actor-token": process.env.TOKEN } : {};
      const payload = { actor: JSON.parse(process.env.ACTOR), book: {} };
      ch.publish("bookstore.rpc", "catalog.create-book", Buffer.from(JSON.stringify(payload)),
        { replyTo: "amq.rabbitmq.reply-to", contentType: "application/json", appId: "orders", headers, expiration: "5000" });
      const res = await Promise.race([reply, new Promise((r) => setTimeout(() => r({ timeout: true }), 5000))]);
      console.log(res.timeout ? "timeout" : res.ok ? "ok" : res.error.code);
      await conn.close();
    })().catch((e) => { console.error(e.message); process.exit(1); });
  '
}

echo "1. Tokens reales"
ADMIN_TOKEN=$(curl -s -X POST -H 'content-type: application/json' "$API/auth/login" \
  -d "{\"email\":\"$AUTH_BOOTSTRAP_ADMIN_EMAIL\",\"password\":\"$AUTH_BOOTSTRAP_ADMIN_PASSWORD\"}" | json "d['accessToken']")
ADMIN_ID=$(curl -s -H "authorization: Bearer $ADMIN_TOKEN" "$API/auth/me" | json "d['id']")
CUSTOMER_TOKEN=$(curl -s -X POST -H 'content-type: application/json' "$API/auth/register" \
  -d "{\"email\":\"identidad.$RUN@libros.co\",\"password\":\"$PASS\",\"fullName\":\"Clienta Identidad\"}" | json "d['accessToken']")
CUSTOMER_ID=$(curl -s -H "authorization: Bearer $CUSTOMER_TOKEN" "$API/auth/me" | json "d['id']")
[[ -n "$ADMIN_ID" && -n "$CUSTOMER_ID" ]] && ok "login del admin y registro de una clienta" || fail "no se obtuvieron los tokens"

echo "2. Un servicio comprometido intenta hacerse pasar por ADMIN"
expect_eq "sin token, declarando ser el admin" \
  "$(rpc_as_orders "{\"id\":\"$ADMIN_ID\",\"role\":\"ADMIN\"}")" FORBIDDEN
expect_eq "con el token de la clienta, declarándose ADMIN" \
  "$(rpc_as_orders "{\"id\":\"$CUSTOMER_ID\",\"role\":\"ADMIN\"}" "$CUSTOMER_TOKEN")" FORBIDDEN
expect_eq "con el token de la clienta, declarando ser el admin" \
  "$(rpc_as_orders "{\"id\":\"$ADMIN_ID\",\"role\":\"ADMIN\"}" "$CUSTOMER_TOKEN")" FORBIDDEN
expect_eq "con un token falsificado (firma alterada)" \
  "$(rpc_as_orders "{\"id\":\"$ADMIN_ID\",\"role\":\"ADMIN\"}" "${ADMIN_TOKEN%?}x")" FORBIDDEN

echo "3. Control: con el token real del admin la identidad pasa"
# El libro vacío no es válido: llegar a VALIDATION_FAILED prueba que la identidad se aceptó.
expect_eq "token del admin → pasa la identidad y lo frena la validación" \
  "$(rpc_as_orders "{\"id\":\"$ADMIN_ID\",\"role\":\"ADMIN\"}" "$ADMIN_TOKEN")" VALIDATION_FAILED

echo "4. El camino normal por el gateway sigue funcionando"
# Consulta las colas de error de los 6 servicios: cada uno verifica el token reenviado.
ERRORS=$(curl -s -H "authorization: Bearer $ADMIN_TOKEN" "$API/admin/dead-letters" \
  | json "sum(1 for x in d if x['error'])")
expect_eq "el admin consulta por el gateway las colas de error (servicios que rechazan)" "$ERRORS" 0
CODE=$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $CUSTOMER_TOKEN" "$API/orders")
expect_eq "la clienta lista sus pedidos (RPC con actor)" "$CODE" 200

echo
if (( FAILS == 0 )); then echo "Identidad firmada: todo OK"; else echo "Identidad firmada: $FAILS fallos"; exit 1; fi
