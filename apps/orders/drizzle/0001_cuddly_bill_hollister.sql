ALTER TYPE "public"."order_status" ADD VALUE 'EXPIRED';--> statement-breakpoint
ALTER TYPE "public"."order_status" ADD VALUE 'CANCELLED';--> statement-breakpoint
ALTER TABLE "order_history" ADD COLUMN "source_message_id" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "customer_email" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "payment_method" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "order_history_source_unique" ON "order_history" USING btree ("source_message_id");