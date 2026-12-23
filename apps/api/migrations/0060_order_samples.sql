ALTER TABLE "order_items" DROP CONSTRAINT "order_items_order_variant_unique";--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "kind" text DEFAULT 'product' NOT NULL;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_variant_kind_unique" UNIQUE("order_id","variant_id","kind");--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_kind_valid" CHECK ("order_items"."kind" IN ('product', 'sample'));--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_one_sample" CHECK ("order_items"."kind" <> 'sample' OR ("order_items"."quantity" = 1 AND "order_items"."measure" = 'piece'));