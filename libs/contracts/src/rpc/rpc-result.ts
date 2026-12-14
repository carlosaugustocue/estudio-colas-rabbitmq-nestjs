/**
 * Respuesta de todo handler RPC. Los errores esperados (credenciales malas,
 * email repetido) viajan como datos, no como excepciones: así el gateway sabe
 * qué código HTTP devolver sin filtrar detalles internos.
 */
export const RPC_ERROR_CODES = [
  'VALIDATION_FAILED',
  'INVALID_CREDENTIALS',
  'ACCOUNT_LOCKED',
  'EMAIL_TAKEN',
  'INVALID_REFRESH_TOKEN',
  /** Enlace de cuenta (verificar email, restablecer contraseña) inválido, usado o vencido. */
  'INVALID_LINK',
  /** Hace falta confirmar el email (por ejemplo, para comprar). */
  'EMAIL_NOT_VERIFIED',
  'TOO_MANY_REQUESTS',
  'NOT_FOUND',
  'FORBIDDEN',
  /** Choque con el estado actual: ISBN repetido, versión desactualizada… */
  'CONFLICT',
  'INSUFFICIENT_STOCK',
  /** Una dependencia externa (la pasarela) no responde: reintentar más tarde. */
  'UNAVAILABLE',
  'INTERNAL',
] as const;

export type RpcErrorCode = (typeof RPC_ERROR_CODES)[number];

export interface RpcError {
  code: RpcErrorCode;
  message: string;
}

export type RpcResult<T> =
  { ok: true; data: T } | { ok: false; error: RpcError };

export const rpcOk = <T>(data: T): RpcResult<T> => ({ ok: true, data });

export const rpcFail = <T = never>(
  code: RpcErrorCode,
  message: string,
): RpcResult<T> => ({
  ok: false,
  error: { code, message },
});
