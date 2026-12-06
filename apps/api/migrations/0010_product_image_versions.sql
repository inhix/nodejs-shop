ALTER TABLE "product_images" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_sort_order_non_negative" CHECK ("product_images"."sort_order" >= 0);--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_version_positive" CHECK ("product_images"."version" > 0);