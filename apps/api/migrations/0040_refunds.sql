CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"payment_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"method" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"amount" integer NOT NULL,
	"currency" char(3) DEFAULT 'UAH' NOT NULL,
	"provider_modified_at" timestamp with time zone,
	"failure_reason" text,
	"last_checked_at" timestamp with time zone,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refunds_reason_valid" CHECK ("refunds"."reason" IN ('order', 'excess', 'manual')),
	CONSTRAINT "refunds_method_valid" CHECK ("refunds"."method" IN ('provider', 'bank_transfer')),
	CONSTRAINT "refunds_status_valid" CHECK ("refunds"."status" IN ('pending', 'processing', 'succeeded', 'failed')),
	CONSTRAINT "refunds_amount_positive" CHECK ("refunds"."amount" > 0),
	CONSTRAINT "refunds_currency_uah" CHECK ("refunds"."currency" = 'UAH'),
	CONSTRAINT "refunds_recorded_by_bank_transfer" CHECK ("refunds"."recorded_by" IS NULL OR "refunds"."method" = 'bank_transfer')
);
--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_one_live_per_payment" ON "refunds" USING btree ("payment_id") WHERE "refunds"."status" <> 'failed';--> statement-breakpoint
CREATE INDEX "refunds_payment_id_idx" ON "refunds" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "refunds_order_id_idx" ON "refunds" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "refunds_recorded_by_idx" ON "refunds" USING btree ("recorded_by");--> statement-breakpoint
CREATE INDEX "refunds_processing_idx" ON "refunds" USING btree ("last_checked_at") WHERE "refunds"."status" = 'processing';