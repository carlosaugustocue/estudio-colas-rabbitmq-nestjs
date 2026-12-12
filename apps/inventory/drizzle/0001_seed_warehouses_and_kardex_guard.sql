-- Migración escrita a mano (drizzle-kit generate --custom).

-- Bodegas iniciales.
INSERT INTO "warehouses" ("code", "name") VALUES
  ('BOG-01', 'Bodega Bogotá'),
  ('MED-01', 'Bodega Medellín')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint

-- El kardex es un registro contable: un movimiento equivocado se corrige
-- con otro movimiento (un ajuste), nunca editando ni borrando el original.
CREATE FUNCTION stock_movements_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'El kardex es de solo inserción: registra un ajuste en lugar de % el movimiento',
    CASE TG_OP WHEN 'UPDATE' THEN 'editar' ELSE 'borrar' END;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER stock_movements_no_update_or_delete
  BEFORE UPDATE OR DELETE ON "stock_movements"
  FOR EACH ROW EXECUTE FUNCTION stock_movements_append_only();
