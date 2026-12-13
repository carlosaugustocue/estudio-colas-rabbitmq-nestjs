ALTER TABLE "orders" ADD COLUMN "subtotal_cents" integer;--> statement-breakpoint
-- Los pedidos anteriores a la fase 5 no tenían descuentos: subtotal = total.
UPDATE "orders" SET "subtotal_cents" = "total_cents" WHERE "subtotal_cents" IS NULL;--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "subtotal_cents" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "discount_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "discounts" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "coupon_code" text;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_total_matches" CHECK ("orders"."total_cents" = "orders"."subtotal_cents" - "orders"."discount_cents");