CREATE TABLE "delivery_cities" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"carrier" text NOT NULL,
	"provider_ref" text NOT NULL,
	"name" text NOT NULL,
	"region" text NOT NULL,
	"search_key" text NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_cities_carrier_provider_ref_unique" UNIQUE("carrier","provider_ref"),
	CONSTRAINT "delivery_cities_carrier_valid" CHECK ("delivery_cities"."carrier" IN ('nova_poshta'))
);
--> statement-breakpoint
CREATE TABLE "pickup_points" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"city_id" uuid NOT NULL,
	"carrier" text NOT NULL,
	"provider_ref" text NOT NULL,
	"kind" text,
	"number" text NOT NULL,
	"name" text NOT NULL,
	"short_address" text NOT NULL,
	"search_key" text NOT NULL,
	"postal_code" text,
	"latitude" double precision,
	"longitude" double precision,
	"max_weight_kg" integer,
	"schedule" jsonb,
	"provider_type" text NOT NULL,
	"provider_category" text NOT NULL,
	"provider_status" text NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pickup_points_carrier_provider_ref_unique" UNIQUE("carrier","provider_ref"),
	CONSTRAINT "pickup_points_carrier_valid" CHECK ("pickup_points"."carrier" IN ('nova_poshta')),
	CONSTRAINT "pickup_points_kind_valid" CHECK ("pickup_points"."kind" IN ('branch', 'locker')),
	CONSTRAINT "pickup_points_active_has_kind" CHECK (NOT "pickup_points"."is_active" OR "pickup_points"."kind" IS NOT NULL),
	CONSTRAINT "pickup_points_max_weight_kg_positive" CHECK ("pickup_points"."max_weight_kg" > 0)
);
--> statement-breakpoint
ALTER TABLE "pickup_points" ADD CONSTRAINT "pickup_points_city_id_delivery_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."delivery_cities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pickup_points_city_id_idx" ON "pickup_points" USING btree ("city_id");