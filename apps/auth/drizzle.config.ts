import { defineConfig } from 'drizzle-kit';

// Solo genera migraciones SQL a partir del esquema; no necesita conexión.
// El servicio las aplica al arrancar (ver infrastructure/database/database.module.ts).
export default defineConfig({
  dialect: 'postgresql',
  schema: './apps/auth/src/infrastructure/database/schema.ts',
  out: './apps/auth/drizzle',
});
