CREATE TABLE "discount_codes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"code" text NOT NULL,
	"kind" text NOT NULL,
	"value" integer NOT NULL,
	"min_order_amount" integer DEFAULT 0 NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"max_redemptions" integer,
	"redemption_count" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discount_codes_kind_valid" CHECK ("discount_codes"."kind" IN ('percent', 'fixed')),
	CONSTRAINT "discount_codes_code_format" CHECK ("discount_codes"."code" ~ '^[A-Z0-9-]{4,32}$'),
	CONSTRAINT "discount_codes_value_range" CHECK (("discount_codes"."kind" = 'percent' AND "discount_codes"."value" BETWEEN 1 AND 100) OR ("discount_codes"."kind" = 'fixed' AND "discount_codes"."value" > 0)),
	CONSTRAINT "discount_codes_min_order_amount_non_negative" CHECK ("discount_codes"."min_order_amount" >= 0),
	CONSTRAINT "discount_codes_redemption_count_non_negative" CHECK ("discount_codes"."redemption_count" >= 0),
	CONSTRAINT "discount_codes_max_redemptions_positive" CHECK ("discount_codes"."max_redemptions" IS NULL OR "discount_codes"."max_redemptions" > 0),
	CONSTRAINT "discount_codes_window_valid" CHECK ("discount_codes"."starts_at" IS NULL OR "discount_codes"."ends_at" IS NULL OR "discount_codes"."ends_at" > "discount_codes"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "discount_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"discount_code_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"user_id" uuid,
	"customer_phone" text NOT NULL,
	"customer_email" text NOT NULL,
	"amount" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discount_redemptions_status_valid" CHECK ("discount_redemptions"."status" IN ('active', 'released')),
	CONSTRAINT "discount_redemptions_amount_positive" CHECK ("discount_redemptions"."amount" > 0),
	CONSTRAINT "discount_redemptions_phone_e164" CHECK ("discount_redemptions"."customer_phone" ~ '^\+380\d{9}$'),
	CONSTRAINT "discount_redemptions_email_format" CHECK ("discount_redemptions"."customer_email" = lower("discount_redemptions"."customer_email") AND "discount_redemptions"."customer_email" ~ '^[^@[:space:]]+@[^@[:space:]]+$')
);
--> statement-breakpoint
ALTER TABLE "discount_redemptions" ADD CONSTRAINT "discount_redemptions_discount_code_id_discount_codes_id_fk" FOREIGN KEY ("discount_code_id") REFERENCES "public"."discount_codes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_redemptions" ADD CONSTRAINT "discount_redemptions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_redemptions" ADD CONSTRAINT "discount_redemptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "discount_codes_code_key" ON "discount_codes" USING btree ("code");--> statement-breakpoint
CREATE INDEX "discount_codes_code_trgm_idx" ON "discount_codes" USING gin ("code" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "discount_redemptions_order_id_key" ON "discount_redemptions" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "discount_redemptions_code_phone_idx" ON "discount_redemptions" USING btree ("discount_code_id","customer_phone") WHERE "discount_redemptions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "discount_redemptions_code_email_idx" ON "discount_redemptions" USING btree ("discount_code_id","customer_email") WHERE "discount_redemptions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "discount_redemptions_code_user_idx" ON "discount_redemptions" USING btree ("discount_code_id","user_id") WHERE "discount_redemptions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "discount_redemptions_user_id_idx" ON "discount_redemptions" USING btree ("user_id");