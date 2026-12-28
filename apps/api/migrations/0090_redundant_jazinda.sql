ALTER TABLE "product_variants" ADD COLUMN "sale_price_amount" integer;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "sale_starts_on" date;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "sale_ends_on" date;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_sale_complete" CHECK (num_nonnulls("product_variants"."sale_price_amount", "product_variants"."sale_starts_on", "product_variants"."sale_ends_on") IN (0, 3));--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_sale_price_lower" CHECK ("product_variants"."sale_price_amount" > 0 AND "product_variants"."sale_price_amount" < "product_variants"."price_amount");--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_sale_days_in_order" CHECK ("product_variants"."sale_starts_on" <= "product_variants"."sale_ends_on");