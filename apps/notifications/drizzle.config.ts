import { defineConfig } from 'drizzle-kit';

// Solo genera migraciones SQL a partir del esquema; no necesita conexión.
// El servicio las aplica al arrancar (PostgresModule de @bookstore/common).
export default defineConfig({
  dialect: 'postgresql',
  schema: './apps/notifications/src/infrastructure/database/schema.ts',
  out: './apps/notifications/drizzle',
});
