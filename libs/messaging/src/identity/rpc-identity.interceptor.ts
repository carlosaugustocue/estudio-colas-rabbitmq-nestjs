import {
  Inject,
  Injectable,
  Logger,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { isRabbitContext } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import { of, type Observable } from 'rxjs';
import { MESSAGE_HEADERS, rpcFail } from '@bookstore/contracts';
import type { AccessTokenVerifier } from '@bookstore/common';
import { claimedIdentity, decideIdentity } from './claimed-identity.js';

export const ACCESS_TOKEN_VERIFIER = Symbol('ACCESS_TOKEN_VERIFIER');

/** Margen para relojes un poco desfasados entre el gateway y el servicio. */
const CLOCK_TOLERANCE_SECONDS = 30;

/**
 * Identidad firmada en cada RPC. Antes, cada servicio confiaba en el `actor`
 * que venía en la petición: cualquiera con acceso a RabbitMQ podía decir "soy
 * ADMIN". Ahora la petición debe traer en el header `x-actor-token` el access
 * token del usuario, firmado por auth (RS256), y su usuario y rol deben
 * coincidir con el `actor`. Si no, se responde FORBIDDEN sin llegar al handler.
 *
 * Es global (APP_INTERCEPTOR) y solo actúa en RPC (mensajes con replyTo) que
 * declaran `actor` o `actorId`; las consultas públicas y los eventos pasan.
 */
@Injectable()
export class RpcIdentityInterceptor implements NestInterceptor {
  private readonly logger = new Logger(RpcIdentityInterceptor.name);

  constructor(
    @Inject(ACCESS_TOKEN_VERIFIER)
    private readonly verifier: AccessTokenVerifier,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    if (!isRabbitContext(context)) {
      return next.handle();
    }
    const [payload, msg] = context.getArgs<[unknown, ConsumeMessage?]>();
    if (!msg?.properties.replyTo) {
      return next.handle(); // un evento o comando, no una petición RPC
    }
    const claimed = claimedIdentity(payload);
    if (!claimed) {
      return next.handle(); // operación pública
    }

    const raw: unknown = msg.properties.headers?.[MESSAGE_HEADERS.ACTOR_TOKEN];
    const present = typeof raw === 'string' && raw.length > 0;
    const claims = present
      ? await this.verifier.verify(raw, {
          clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
        })
      : null;
    const decision = decideIdentity(claimed, { present, claims });
    if (decision.allowed) {
      return next.handle();
    }

    this.logger.warn({
      msg: 'RPC rechazada: identidad sin firma válida',
      routingKey: msg.fields.routingKey,
      reason: decision.reason,
      claimedRole: claimed.role,
      appId: msg.properties.appId,
    });
    return of(rpcFail('FORBIDDEN', 'Identidad no verificada'));
  }
}
