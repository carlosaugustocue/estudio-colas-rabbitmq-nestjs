ALTER TYPE "public"."notification_type" ADD VALUE 'EMAIL_VERIFICATION' BEFORE 'ORDER_PLACED';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'PASSWORD_RESET' BEFORE 'ORDER_PLACED';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'PASSWORD_CHANGED' BEFORE 'ORDER_PLACED';