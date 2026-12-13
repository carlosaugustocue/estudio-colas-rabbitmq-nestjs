#!/usr/bin/env node
// Escucha el push del gateway e imprime cada mensaje como una línea JSON.
//
//   node scripts/push-listen.mjs <access-token> [segundos]
//   ACCESS_TOKEN=... node scripts/push-listen.mjs - 60
//
// El token se envía como primer mensaje (nunca en la URL). Con "-" se lee de
// la variable ACCESS_TOKEN, para que no quede en el historial de la terminal.
// Sin token conecta sin autenticar (sirve para ver que el servidor cierra).
const [tokenArg = '', secondsArg = '30'] = process.argv.slice(2);
const token = tokenArg === '-' ? (process.env.ACCESS_TOKEN ?? '') : tokenArg;
const seconds = Number(secondsArg);
const url = process.env.PUSH_URL ?? `ws://localhost:${process.env.GATEWAY_PORT ?? 3000}/api/ws`;

const print = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const socket = new WebSocket(url);

socket.addEventListener('open', () => {
  print({ event: 'open' });
  if (token) {
    socket.send(JSON.stringify({ event: 'auth', data: { token } }));
  }
});
socket.addEventListener('message', (message) => {
  try {
    print(JSON.parse(String(message.data)));
  } catch {
    print({ event: 'unparsable' });
  }
});
socket.addEventListener('close', (event) => {
  print({ event: 'closed', code: event.code, reason: event.reason });
  process.exit(0);
});
socket.addEventListener('error', () => print({ event: 'error' }));

setTimeout(() => socket.close(1000, 'fin'), seconds * 1000).unref();
