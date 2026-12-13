ALTER TYPE "public"."notification_type" ADD VALUE 'ORDER_PREPARING' BEFORE 'STOCK_LOW';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'ORDER_SHIPPED' BEFORE 'STOCK_LOW';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'ORDER_DELIVERED' BEFORE 'STOCK_LOW';