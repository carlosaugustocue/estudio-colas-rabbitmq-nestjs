import type { Logger } from '@nestjs/common';
import type { ConsumeMessage } from 'amqplib';
import type { z } from 'zod';
import {
  EXCHANGES,
  MESSAGE_HEADERS,
  rpcFail,
  type RpcResult,
} from '@bookstore/contracts';

/** "catalog.create-book" → "catalog.rpc.create-book" (la cola empieza por el nombre del servicio). */
export function rpcQueueName(routingKey: string): string {
  const [service, ...operation] = routingKey.split('.');
  if (!service || operation.length === 0) {
    throw new Error(`Routing key RPC inválida: "${routingKey}"`);
  }
  return `${service}.rpc.${operation.join('.')}`;
}

/** Opciones de @RabbitRPC para una operación. */
export const rpcSubscription = (routingKey: string) => ({
  exchange: EXCHANGES.RPC,
  routingKey,
  queue: rpcQueueName(routingKey),
  queueOptions: { durable: true },
});

/** correlationId de trazado que viaja en el header (en RPC la propiedad AMQP la usa la librería). */
export function correlationIdOf(msg: ConsumeMessage): string | undefined {
  const value: unknown =
    msg.properties.headers?.[MESSAGE_HEADERS.CORRELATION_ID];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Esqueleto común de un handler RPC: vuelve a validar la petición (ningún
 * servicio confía en lo que llega por la red) y convierte cualquier error
 * inesperado en INTERNAL, sin filtrar detalles al que llama.
 */
export async function handleRpc<S extends z.ZodType, R>(
  logger: Logger,
  operation: string,
  schema: S,
  payload: unknown,
  action: (req: z.infer<S>) => Promise<RpcResult<R>>,
): Promise<RpcResult<R>> {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    return rpcFail('VALIDATION_FAILED', 'Datos inválidos');
  }
  try {
    return await action(parsed.data);
  } catch (error: unknown) {
    logger.error({ msg: 'Error inesperado en RPC', operation, err: error });
    return rpcFail('INTERNAL', 'Error interno');
  }
}
