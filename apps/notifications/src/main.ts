import { bootstrapInternalService } from '@bookstore/common';
import { NotificationsModule } from './notifications.module.js';

await bootstrapInternalService(NotificationsModule, 'NOTIFICATIONS_PORT');
