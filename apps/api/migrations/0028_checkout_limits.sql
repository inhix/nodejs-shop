ALTER TABLE "orders" ADD COLUMN "guest_cart_token_hash" text;--> statement-breakpoint
CREATE INDEX "orders_guest_cart_unpaid_idx" ON "orders" USING btree ("guest_cart_token_hash") WHERE "orders"."status" = 'pending_payment';--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_guest_cart_for_guests" CHECK ("orders"."guest_cart_token_hash" IS NULL OR "orders"."user_id" IS NULL);