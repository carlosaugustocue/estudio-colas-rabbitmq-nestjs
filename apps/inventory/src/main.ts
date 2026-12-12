import { bootstrapInternalService } from '@bookstore/common';
import { InventoryModule } from './inventory.module.js';

await bootstrapInternalService(InventoryModule, 'INVENTORY_PORT');
