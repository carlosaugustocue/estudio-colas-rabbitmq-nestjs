import { Module } from '@nestjs/common';
import { CartController, OrdersController } from './orders.controller.js';

@Module({ controllers: [CartController, OrdersController] })
export class OrdersGatewayModule {}
