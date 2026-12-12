import { bootstrapInternalService } from '@bookstore/common';
import { CatalogModule } from './catalog.module.js';

await bootstrapInternalService(CatalogModule, 'CATALOG_PORT');
