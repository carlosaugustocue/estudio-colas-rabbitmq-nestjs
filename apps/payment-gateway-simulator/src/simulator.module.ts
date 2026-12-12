import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { createEnvValidator, createLoggerModule } from '@bookstore/common';
import { simulatorEnvSchema } from './config/simulator.env.js';
import { GatewaySimulatorController } from './gateway-simulator.controller.js';
import { GatewaySimulatorService } from './gateway-simulator.service.js';
import { WebhookSender } from './webhook-sender.js';

/** Sistema externo simulado: no usa RabbitMQ ni base de datos, y no sabe nada de la librería. */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: createEnvValidator(simulatorEnvSchema),
    }),
    createLoggerModule('payment-gateway-simulator'),
  ],
  controllers: [GatewaySimulatorController],
  providers: [GatewaySimulatorService, WebhookSender],
})
export class SimulatorModule {}
