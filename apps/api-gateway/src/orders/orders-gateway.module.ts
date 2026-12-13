import { Module } from '@nestjs/common';
import {
  AddressesController,
  CartController,
  FulfillmentController,
  OrdersController,
} from './orders.controller.js';

@Module({
  controllers: [
    CartController,
    OrdersController,
    AddressesController,
    FulfillmentController,
  ],
})
export class OrdersGatewayModule {}
