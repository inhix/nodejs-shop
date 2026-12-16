CREATE TABLE "fiscal_receipts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payment_id" uuid,
	"refund_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"amount" integer NOT NULL,
	"fiscal_code" text,
	"tax_url" text,
	"issued_at" timestamp with time zone,
	"failure_reason" text,
	"related_receipt_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_receipts_kind_valid" CHECK ("fiscal_receipts"."kind" IN ('sale', 'return')),
	CONSTRAINT "fiscal_receipts_status_valid" CHECK ("fiscal_receipts"."status" IN ('pending', 'issued', 'failed')),
	CONSTRAINT "fiscal_receipts_amount_positive" CHECK ("fiscal_receipts"."amount" > 0),
	CONSTRAINT "fiscal_receipts_kind_matches_source" CHECK (("fiscal_receipts"."kind" = 'sale' AND "fiscal_receipts"."payment_id" IS NOT NULL AND "fiscal_receipts"."refund_id" IS NULL)
        OR ("fiscal_receipts"."kind" = 'return' AND "fiscal_receipts"."refund_id" IS NOT NULL AND "fiscal_receipts"."payment_id" IS NULL)),
	CONSTRAINT "fiscal_receipts_issued_has_fiscal_code" CHECK ("fiscal_receipts"."status" <> 'issued' OR ("fiscal_receipts"."fiscal_code" IS NOT NULL AND "fiscal_receipts"."issued_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_related_receipt_id_fiscal_receipts_id_fk" FOREIGN KEY ("related_receipt_id") REFERENCES "public"."fiscal_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_receipts_payment_id_key" ON "fiscal_receipts" USING btree ("payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_receipts_refund_id_key" ON "fiscal_receipts" USING btree ("refund_id");--> statement-breakpoint
CREATE INDEX "fiscal_receipts_order_id_idx" ON "fiscal_receipts" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "fiscal_receipts_related_receipt_id_idx" ON "fiscal_receipts" USING btree ("related_receipt_id");