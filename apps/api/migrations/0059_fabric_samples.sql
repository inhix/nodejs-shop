ALTER TABLE "cart_items" DROP CONSTRAINT "cart_items_cart_variant_unique";--> statement-breakpoint
ALTER TABLE "cart_items" ADD COLUMN "kind" text DEFAULT 'product' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "sample_price_amount" integer;--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_cart_variant_kind_unique" UNIQUE("cart_id","variant_id","kind");--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_kind_valid" CHECK ("cart_items"."kind" IN ('product', 'sample'));--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_one_sample" CHECK ("cart_items"."kind" <> 'sample' OR "cart_items"."quantity" = 1);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_sample_price_amount_positive" CHECK ("products"."sample_price_amount" > 0);