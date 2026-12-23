ALTER TABLE "product_variants" ADD COLUMN "measure" text DEFAULT 'piece' NOT NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "min_quantity" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "quantity_step" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_measure_known" CHECK ("product_variants"."measure" IN ('piece', 'length'));--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_min_quantity_positive" CHECK ("product_variants"."min_quantity" > 0);--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_quantity_step_positive" CHECK ("product_variants"."quantity_step" > 0);--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_quantities_fit_measure" CHECK (CASE "product_variants"."measure"
        WHEN 'piece' THEN "product_variants"."min_quantity" = 1 AND "product_variants"."quantity_step" = 1
        ELSE "product_variants"."min_quantity" <= 1000 AND "product_variants"."quantity_step" <= 1000
      END);