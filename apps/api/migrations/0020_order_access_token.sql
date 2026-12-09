ALTER TABLE "orders" ADD COLUMN "access_token_hash" text;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_access_token_hash_unique" UNIQUE("access_token_hash");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_token_for_guests" CHECK (("orders"."user_id" IS NULL) = ("orders"."access_token_hash" IS NOT NULL));