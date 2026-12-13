import { bootstrapInternalService } from '@bookstore/common';
import { PromotionsModule } from './promotions.module.js';

await bootstrapInternalService(PromotionsModule, 'PROMOTIONS_PORT');
