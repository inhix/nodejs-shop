CREATE TABLE "payment_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"provider" text NOT NULL,
	"dedup_key" text NOT NULL,
	"payment_id" uuid,
	"outcome" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_events_provider_dedup_key_unique" UNIQUE("provider","dedup_key"),
	CONSTRAINT "payment_events_provider_valid" CHECK ("payment_events"."provider" IN ('monobank', 'liqpay', 'nova_poshta')),
	CONSTRAINT "payment_events_outcome_valid" CHECK ("payment_events"."outcome" IN ('applied', 'stale', 'ignored')),
	CONSTRAINT "payment_events_payload_object" CHECK (jsonb_typeof("payment_events"."payload") = 'object')
);
--> statement-breakpoint
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_events_payment_id_idx" ON "payment_events" USING btree ("payment_id");