import { bootstrapInternalService } from '@bookstore/common';
import { AuthModule } from './auth.module.js';

await bootstrapInternalService(AuthModule, 'AUTH_PORT');
