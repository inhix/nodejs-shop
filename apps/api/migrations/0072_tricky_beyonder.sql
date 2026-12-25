ALTER TABLE "fiscal_receipts" DROP CONSTRAINT "fiscal_receipts_issued_has_fiscal_code";--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "recorded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "recorded_by" uuid;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fiscal_receipts_recorded_by_idx" ON "fiscal_receipts" USING btree ("recorded_by");--> statement-breakpoint
CREATE INDEX "fiscal_receipts_fiscal_code_idx" ON "fiscal_receipts" USING btree ("fiscal_code");--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_recorded_is_issued" CHECK (("fiscal_receipts"."recorded_at" IS NULL AND "fiscal_receipts"."recorded_by" IS NULL)
        OR ("fiscal_receipts"."recorded_at" IS NOT NULL AND "fiscal_receipts"."recorded_by" IS NOT NULL AND "fiscal_receipts"."status" = 'issued'));--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_issued_has_fiscal_code" CHECK ("fiscal_receipts"."status" <> 'issued' OR ("fiscal_receipts"."fiscal_code" IS NOT NULL AND ("fiscal_receipts"."issued_at" IS NOT NULL OR "fiscal_receipts"."recorded_at" IS NOT NULL)));