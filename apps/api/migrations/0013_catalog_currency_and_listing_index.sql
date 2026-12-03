DROP INDEX "products_listing_idx";--> statement-breakpoint
CREATE INDEX "products_listing_idx" ON "products" USING btree ("category_id","id" DESC NULLS FIRST) WHERE "products"."status" = 'active' AND "products"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_currency_uah" CHECK ("product_variants"."currency" = 'UAH');