ALTER TABLE "orders" ADD COLUMN "checkout_key" text;--> statement-breakpoint
CREATE INDEX "orders_open_cod_phone_idx" ON "orders" USING btree ("customer_phone") WHERE "orders"."payment_method" = 'cod' AND "orders"."status" IN ('confirmed', 'fulfilling', 'shipped');--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_checkout_key_unique" UNIQUE("checkout_key");