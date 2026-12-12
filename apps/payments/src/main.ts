import { bootstrapInternalService } from '@bookstore/common';
import { PaymentsModule } from './payments.module.js';

// rawBody: el webhook de la pasarela se verifica con HMAC sobre los bytes exactos recibidos.
await bootstrapInternalService(PaymentsModule, 'PAYMENTS_PORT', {
  rawBody: true,
});
