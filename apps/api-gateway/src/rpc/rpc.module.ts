import {
  Global,
  Module,
  RequestMethod,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import {
  ActorTokenContext,
  ActorTokenMiddleware,
} from './actor-token.context.js';
import { RpcClient } from './rpc-client.js';

/** RpcClient disponible para todos los controladores del gateway. */
@Global()
@Module({
  providers: [RpcClient, ActorTokenContext],
  exports: [RpcClient],
})
export class RpcModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(ActorTokenMiddleware)
      .forRoutes({ path: '{*path}', method: RequestMethod.ALL });
  }
}
