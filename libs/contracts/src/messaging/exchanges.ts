/**
 * Exchanges compartidos. Los crea `infra/rabbitmq/init.sh`; los servicios
 * solo verifican que existan, nunca los declaran.
 */
export const EXCHANGES = {
  /** Eventos de dominio: algo que YA pasó (topic: `order.confirmed`, `payment.*`). */
  EVENTS: 'bookstore.events',
  /** Comandos: le piden a un servicio concreto que haga algo. */
  COMMANDS: 'bookstore.commands',
  /** Request/reply cuando se necesita una respuesta inmediata. */
  RPC: 'bookstore.rpc',
  /** Colas de espera con TTL para reintentar con backoff. */
  RETRY: 'bookstore.retry',
  /** Destino de los mensajes que agotaron sus reintentos. */
  DEAD_LETTER: 'bookstore.dlx',
  /** Mensajes programados (expiración de reservas y pedidos). */
  DELAYED: 'bookstore.delayed',
} as const;

export type ExchangeName = (typeof EXCHANGES)[keyof typeof EXCHANGES];

export const EXCHANGE_TYPES: Record<ExchangeName, 'topic' | 'direct'> = {
  [EXCHANGES.EVENTS]: 'topic',
  [EXCHANGES.COMMANDS]: 'direct',
  [EXCHANGES.RPC]: 'direct',
  [EXCHANGES.RETRY]: 'direct',
  [EXCHANGES.DEAD_LETTER]: 'direct',
  [EXCHANGES.DELAYED]: 'direct',
};
