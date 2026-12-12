import { bootstrapInternalService } from '@bookstore/common';
import { OrdersModule } from './orders.module.js';

await bootstrapInternalService(OrdersModule, 'ORDERS_PORT');
