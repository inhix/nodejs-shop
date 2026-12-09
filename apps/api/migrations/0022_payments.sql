CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"method" text NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text,
	"status" text DEFAULT 'created' NOT NULL,
	"amount" integer NOT NULL,
	"currency" char(3) DEFAULT 'UAH' NOT NULL,
	"idempotency_key" text,
	"payment_action" jsonb,
	"expires_at" timestamp with time zone,
	"provider_modified_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"failure_reason" text,
	"excess_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_provider_ref_unique" UNIQUE("provider","provider_ref"),
	CONSTRAINT "payments_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "payments_method_valid" CHECK ("payments"."method" IN ('card', 'cod')),
	CONSTRAINT "payments_provider_valid" CHECK ("payments"."provider" IN ('monobank', 'liqpay', 'nova_poshta')),
	CONSTRAINT "payments_status_valid" CHECK ("payments"."status" IN ('created', 'processing', 'succeeded', 'failed', 'expired')),
	CONSTRAINT "payments_excess_reason_valid" CHECK ("payments"."excess_reason" IN ('duplicate', 'order_not_payable')),
	CONSTRAINT "payments_method_provider" CHECK (("payments"."method" = 'cod') = ("payments"."provider" = 'nova_poshta')),
	CONSTRAINT "payments_excess_only_succeeded" CHECK ("payments"."excess_reason" IS NULL OR "payments"."status" = 'succeeded'),
	CONSTRAINT "payments_currency_uah" CHECK ("payments"."currency" = 'UAH'),
	CONSTRAINT "payments_amount_positive" CHECK ("payments"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payments_order_id_idx" ON "payments" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "payments_open_idx" ON "payments" USING btree ("created_at") WHERE "payments"."status" IN ('created', 'processing');