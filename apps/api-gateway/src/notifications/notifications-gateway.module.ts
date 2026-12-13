import { Module } from '@nestjs/common';
import { GatewayAuthModule } from '../auth/auth.module.js';
import { NotificationsController } from './notifications.controller.js';
import { PushConsumer } from './push.consumer.js';
import { PushGateway } from './push.gateway.js';
import { PushRegistry } from './push-registry.js';

@Module({
  imports: [GatewayAuthModule],
  controllers: [NotificationsController],
  providers: [PushRegistry, PushGateway, PushConsumer],
})
export class NotificationsGatewayModule {}
