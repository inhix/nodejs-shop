CREATE TABLE "shipments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"pickup_point_id" uuid NOT NULL,
	"carrier" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"claimed_until" timestamp with time zone,
	"recipient_ref" text,
	"recipient_contact_ref" text,
	"waybill_ref" text,
	"waybill_number" text,
	"delivery_cost_amount" integer,
	"estimated_delivery_date" date,
	"weight_grams" integer NOT NULL,
	"length_cm" integer NOT NULL,
	"width_cm" integer NOT NULL,
	"height_cm" integer NOT NULL,
	"declared_value_amount" integer NOT NULL,
	"cod_amount" integer,
	"error_codes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipments_waybill_number_unique" UNIQUE("carrier","waybill_number"),
	CONSTRAINT "shipments_carrier_valid" CHECK ("shipments"."carrier" IN ('nova_poshta')),
	CONSTRAINT "shipments_status_valid" CHECK ("shipments"."status" IN ('queued', 'creating', 'created', 'failed')),
	CONSTRAINT "shipments_created_has_waybill" CHECK (("shipments"."status" = 'created') = ("shipments"."waybill_number" IS NOT NULL)),
	CONSTRAINT "shipments_claim_while_creating" CHECK (("shipments"."status" = 'creating') = ("shipments"."claimed_until" IS NOT NULL)),
	CONSTRAINT "shipments_weight_grams_positive" CHECK ("shipments"."weight_grams" > 0),
	CONSTRAINT "shipments_length_cm_positive" CHECK ("shipments"."length_cm" > 0),
	CONSTRAINT "shipments_width_cm_positive" CHECK ("shipments"."width_cm" > 0),
	CONSTRAINT "shipments_height_cm_positive" CHECK ("shipments"."height_cm" > 0),
	CONSTRAINT "shipments_declared_value_amount_non_negative" CHECK ("shipments"."declared_value_amount" >= 0),
	CONSTRAINT "shipments_cod_amount_positive" CHECK ("shipments"."cod_amount" > 0),
	CONSTRAINT "shipments_error_codes_array" CHECK (jsonb_typeof("shipments"."error_codes") = 'array')
);
--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_pickup_point_id_pickup_points_id_fk" FOREIGN KEY ("pickup_point_id") REFERENCES "public"."pickup_points"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shipments_one_live_per_order" ON "shipments" USING btree ("order_id") WHERE "shipments"."status" <> 'failed';--> statement-breakpoint
CREATE INDEX "shipments_order_id_idx" ON "shipments" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "shipments_pickup_point_id_idx" ON "shipments" USING btree ("pickup_point_id");--> statement-breakpoint
CREATE INDEX "shipments_requested_by_idx" ON "shipments" USING btree ("requested_by");