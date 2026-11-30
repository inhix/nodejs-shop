CREATE TABLE "inventory_reservations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_reservations_order_variant_unique" UNIQUE("order_id","variant_id"),
	CONSTRAINT "inventory_reservations_quantity_positive" CHECK ("inventory_reservations"."quantity" > 0),
	CONSTRAINT "inventory_reservations_status_valid" CHECK ("inventory_reservations"."status" IN ('active', 'consumed', 'released'))
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"product_name" jsonb NOT NULL,
	"sku" text NOT NULL,
	"unit_price_amount" integer NOT NULL,
	"quantity" integer NOT NULL,
	"line_total_amount" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_items_order_variant_unique" UNIQUE("order_id","variant_id"),
	CONSTRAINT "order_items_quantity_positive" CHECK ("order_items"."quantity" > 0),
	CONSTRAINT "order_items_unit_price_amount_non_negative" CHECK ("order_items"."unit_price_amount" >= 0),
	CONSTRAINT "order_items_line_total_adds_up" CHECK ("order_items"."line_total_amount" = "order_items"."unit_price_amount" * "order_items"."quantity"),
	CONSTRAINT "order_items_product_name_localized" CHECK ("order_items"."product_name" IS NULL OR coalesce(jsonb_typeof("order_items"."product_name") = 'object' AND jsonb_typeof("order_items"."product_name" -> 'uk') = 'string' AND btrim("order_items"."product_name" ->> 'uk') <> '', false))
);
--> statement-breakpoint
CREATE TABLE "order_status_history" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"event" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_status_history_from_status_valid" CHECK ("order_status_history"."from_status" IN ('pending_payment', 'confirmed', 'paid', 'fulfilling', 'shipped', 'delivered', 'completed', 'refund_pending', 'cancelled', 'refunded', 'returned')),
	CONSTRAINT "order_status_history_to_status_valid" CHECK ("order_status_history"."to_status" IN ('pending_payment', 'confirmed', 'paid', 'fulfilling', 'shipped', 'delivered', 'completed', 'refund_pending', 'cancelled', 'refunded', 'returned')),
	CONSTRAINT "order_status_history_event_valid" CHECK ("order_status_history"."event" IN ('order_placed', 'payment_succeeded', 'switched_to_cod', 'fulfilment_started', 'parcel_accepted', 'parcel_delivered', 'return_period_ended', 'reservation_expired', 'cancel_requested', 'parcel_returned', 'return_received', 'refund_completed')),
	CONSTRAINT "order_status_history_actor_type_valid" CHECK ("order_status_history"."actor_type" IN ('customer', 'staff', 'system')),
	CONSTRAINT "order_status_history_status_changes" CHECK ("order_status_history"."from_status" IS NULL OR "order_status_history"."from_status" <> "order_status_history"."to_status"),
	CONSTRAINT "order_status_history_first_row" CHECK (("order_status_history"."from_status" IS NULL) = ("order_status_history"."event" = 'order_placed'))
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"number" bigint GENERATED ALWAYS AS IDENTITY (sequence name "orders_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 100001 CACHE 1),
	"status" text NOT NULL,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"payment_method" text NOT NULL,
	"customer_email" text NOT NULL,
	"customer_phone" text NOT NULL,
	"customer_name" text NOT NULL,
	"currency" char(3) DEFAULT 'UAH' NOT NULL,
	"subtotal_amount" integer NOT NULL,
	"discount_amount" integer DEFAULT 0 NOT NULL,
	"shipping_amount" integer DEFAULT 0 NOT NULL,
	"total_amount" integer NOT NULL,
	"payment_due_at" timestamp with time zone,
	"locale" text DEFAULT 'uk' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_number_unique" UNIQUE("number"),
	CONSTRAINT "orders_status_valid" CHECK ("orders"."status" IN ('pending_payment', 'confirmed', 'paid', 'fulfilling', 'shipped', 'delivered', 'completed', 'refund_pending', 'cancelled', 'refunded', 'returned')),
	CONSTRAINT "orders_payment_method_valid" CHECK ("orders"."payment_method" IN ('card', 'cod')),
	CONSTRAINT "orders_locale_valid" CHECK ("orders"."locale" IN ('uk', 'en')),
	CONSTRAINT "orders_subtotal_amount_non_negative" CHECK ("orders"."subtotal_amount" >= 0),
	CONSTRAINT "orders_discount_amount_non_negative" CHECK ("orders"."discount_amount" >= 0),
	CONSTRAINT "orders_shipping_amount_non_negative" CHECK ("orders"."shipping_amount" >= 0),
	CONSTRAINT "orders_total_amount_non_negative" CHECK ("orders"."total_amount" >= 0),
	CONSTRAINT "orders_discount_within_subtotal" CHECK ("orders"."discount_amount" <= "orders"."subtotal_amount"),
	CONSTRAINT "orders_total_adds_up" CHECK ("orders"."total_amount" = "orders"."subtotal_amount" - "orders"."discount_amount" + "orders"."shipping_amount"),
	CONSTRAINT "orders_payment_due_card_only" CHECK ("orders"."payment_method" = 'card' OR "orders"."payment_due_at" IS NULL),
	CONSTRAINT "orders_customer_phone_e164" CHECK ("orders"."customer_phone" ~ '^\+[1-9][0-9]{7,14}$'),
	CONSTRAINT "orders_customer_email_format" CHECK ("orders"."customer_email" = lower("orders"."customer_email") AND position('@' in "orders"."customer_email") > 1),
	CONSTRAINT "orders_customer_name_present" CHECK (btrim("orders"."customer_name") <> '')
);
--> statement-breakpoint
CREATE TABLE "stock_levels" (
	"variant_id" uuid PRIMARY KEY NOT NULL,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_levels_on_hand_non_negative" CHECK ("stock_levels"."on_hand" >= 0),
	CONSTRAINT "stock_levels_reserved_non_negative" CHECK ("stock_levels"."reserved" >= 0),
	CONSTRAINT "stock_levels_reserved_within_on_hand" CHECK ("stock_levels"."reserved" <= "stock_levels"."on_hand")
);
--> statement-breakpoint
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_variant_id_stock_levels_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."stock_levels"("variant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inventory_reservations_variant_id_idx" ON "inventory_reservations" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX "order_items_variant_id_idx" ON "order_items" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX "order_status_history_order_id_created_at_idx" ON "order_status_history" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_payment_due_idx" ON "orders" USING btree ("payment_due_at") WHERE "orders"."status" = 'pending_payment';--> statement-breakpoint
CREATE INDEX "orders_delivered_idx" ON "orders" USING btree ("status_changed_at") WHERE "orders"."status" = 'delivered';