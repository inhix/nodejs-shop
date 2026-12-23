CREATE TABLE "product_details" (
	"product_id" uuid PRIMARY KEY NOT NULL,
	"composition" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fibre_group" text,
	"width_cm" integer,
	"density_gsm" integer,
	"pattern" text,
	"care" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_details_composition_array" CHECK (jsonb_typeof("product_details"."composition") = 'array'),
	CONSTRAINT "product_details_fibre_group_valid" CHECK ("product_details"."fibre_group" IN ('cotton', 'linen', 'viscose', 'polyester', 'wool', 'silk', 'elastane', 'polyamide', 'acrylic', 'mixed')),
	CONSTRAINT "product_details_fibre_group_with_composition" CHECK (("product_details"."fibre_group" IS NULL) = (jsonb_array_length("product_details"."composition") = 0)),
	CONSTRAINT "product_details_width_cm_range" CHECK ("product_details"."width_cm" BETWEEN 30 AND 400),
	CONSTRAINT "product_details_density_gsm_range" CHECK ("product_details"."density_gsm" BETWEEN 20 AND 1000),
	CONSTRAINT "product_details_pattern_valid" CHECK ("product_details"."pattern" IN ('plain', 'stripes', 'check', 'dots', 'floral', 'print')),
	CONSTRAINT "product_details_care_localized" CHECK ("product_details"."care" IS NULL OR coalesce(jsonb_typeof("product_details"."care") = 'object' AND jsonb_typeof("product_details"."care" -> 'uk') = 'string' AND btrim("product_details"."care" ->> 'uk') <> '', false))
);
--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "color_families" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "swatch_hex" text;--> statement-breakpoint
ALTER TABLE "product_details" ADD CONSTRAINT "product_details_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_color_families_known" CHECK ("product_variants"."color_families" <@ ARRAY['white', 'beige', 'yellow', 'orange', 'red', 'pink', 'purple', 'blue', 'light_blue', 'green', 'grey', 'black']::text[] AND cardinality("product_variants"."color_families") <= 2);--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_swatch_hex_format" CHECK ("product_variants"."swatch_hex" ~ '^#[0-9a-f]{6}$');