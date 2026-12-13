import { Module, type DynamicModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TerminusModule } from '@nestjs/terminus';
import { createEnvValidator, createLoggerModule } from '@bookstore/common';
import { MessagingModule } from '@bookstore/messaging';
import { gatewayEnvSchema } from './config/gateway.env.js';
import { DiagnosticsController } from './diagnostics/diagnostics.controller.js';
import {
  SYSTEM_PING_QUEUE,
  SystemPingConsumer,
} from './diagnostics/system-ping.consumer.js';
import { GatewayAuthModule } from './auth/auth.module.js';
import { CatalogGatewayModule } from './catalog/catalog-gateway.module.js';
import { AdminGatewayModule } from './admin/admin-gateway.module.js';
import { OrdersGatewayModule } from './orders/orders-gateway.module.js';
import { PaymentsGatewayModule } from './payments/payments-gateway.module.js';
import { PromotionsGatewayModule } from './promotions/promotions-gateway.module.js';
import { NotificationsGatewayModule } from './notifications/notifications-gateway.module.js';
import { HealthController } from './health/health.controller.js';
import { RedisModule } from './redis/redis.module.js';
import { RpcModule } from './rpc/rpc.module.js';

/** Las rutas de diagnóstico no se registran en producción. */
@Module({})
class DiagnosticsModule {
  static register(): DynamicModule {
    const enabled = process.env.NODE_ENV !== 'production';
    return {
      module: DiagnosticsModule,
      controllers: enabled ? [DiagnosticsController] : [],
      providers: enabled ? [SystemPingConsumer] : [],
    };
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: createEnvValidator(gatewayEnvSchema),
    }),
    createLoggerModule('gateway'),
    MessagingModule.forService({
      service: 'gateway',
      consumerQueues: [SYSTEM_PING_QUEUE],
    }),
    RedisModule,
    TerminusModule,
    RpcModule,
    GatewayAuthModule,
    CatalogGatewayModule,
    OrdersGatewayModule,
    PaymentsGatewayModule,
    PromotionsGatewayModule,
    NotificationsGatewayModule,
    AdminGatewayModule,
    DiagnosticsModule.register(),
  ],
  controllers: [HealthController],
})
export class ApiGatewayModule {}
