export interface RabbitConnectionParams {
  user: string;
  password: string;
  host: string;
  port: number;
  vhost: string;
}

/** URI AMQP con cada parte escapada, para que una contraseña con `@` o `/` no la rompa. */
export function buildRabbitUri({
  user,
  password,
  host,
  port,
  vhost,
}: RabbitConnectionParams): string {
  const enc = encodeURIComponent;
  return `amqp://${enc(user)}:${enc(password)}@${host}:${port}/${enc(vhost)}`;
}
