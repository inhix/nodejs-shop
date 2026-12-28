CREATE TABLE "back_in_stock_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"variant_id" uuid NOT NULL,
	"email" text NOT NULL,
	"locale" text NOT NULL,
	"back_since" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "back_in_stock_requests_variant_id_email_unique" UNIQUE("variant_id","email"),
	CONSTRAINT "back_in_stock_requests_email_normalised" CHECK ("back_in_stock_requests"."email" = lower("back_in_stock_requests"."email") AND "back_in_stock_requests"."email" ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
	CONSTRAINT "back_in_stock_requests_locale_valid" CHECK ("back_in_stock_requests"."locale" IN ('uk', 'en', 'ru'))
);
--> statement-breakpoint
ALTER TABLE "back_in_stock_requests" ADD CONSTRAINT "back_in_stock_requests_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "back_in_stock_requests_email_idx" ON "back_in_stock_requests" USING btree ("email");