import { Global, Module } from '@nestjs/common';
import { RpcClient } from './rpc-client.js';

/** RpcClient disponible para todos los controladores del gateway. */
@Global()
@Module({
  providers: [RpcClient],
  exports: [RpcClient],
})
export class RpcModule {}
