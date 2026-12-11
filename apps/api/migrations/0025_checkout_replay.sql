ALTER TABLE "orders" ADD COLUMN "access_token_sealed" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "checkout_fingerprint" text;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_sealed_token_for_guests" CHECK ("orders"."access_token_sealed" IS NULL OR "orders"."user_id" IS NULL);