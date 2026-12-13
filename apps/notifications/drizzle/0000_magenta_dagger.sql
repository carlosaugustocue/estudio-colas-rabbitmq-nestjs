CREATE TYPE "public"."email_status" AS ENUM('PENDING', 'SENT', 'FAILED', 'SKIPPED');--> statement-breakpoint
CREATE TYPE "public"."notification_type" AS ENUM('WELCOME', 'ORDER_PLACED', 'ORDER_CONFIRMED', 'ORDER_PAYMENT_FAILED', 'ORDER_REJECTED', 'ORDER_EXPIRED', 'ORDER_CANCELLED', 'STOCK_LOW', 'REFUND_FAILED');--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('CUSTOMER', 'ADMIN', 'WAREHOUSE');--> statement-breakpoint
CREATE TABLE "notification_reads" (
	"notification_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_reads_notification_id_user_id_pk" PRIMARY KEY("notification_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_message_id" text NOT NULL,
	"type" "notification_type" NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recipient_user_id" uuid,
	"recipient_roles" "role"[],
	"pushed_at" timestamp with time zone,
	"email_to" text,
	"email_status" "email_status" NOT NULL,
	"email_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_source_message_id_unique" UNIQUE("source_message_id"),
	CONSTRAINT "notifications_one_recipient" CHECK (("notifications"."recipient_user_id" is null) <> ("notifications"."recipient_roles" is null))
);
--> statement-breakpoint
ALTER TABLE "notification_reads" ADD CONSTRAINT "notification_reads_notification_id_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notifications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("recipient_user_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_roles_idx" ON "notifications" USING gin ("recipient_roles");