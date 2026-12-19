ALTER TABLE "fiscal_receipts" ADD COLUMN "waybill_number" text;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "draft_ref" text;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "provider_receipt_id" uuid;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_draft_is_sale" CHECK ("fiscal_receipts"."waybill_number" IS NULL OR "fiscal_receipts"."kind" = 'sale');--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_draft_has_waybill" CHECK ("fiscal_receipts"."draft_ref" IS NULL OR "fiscal_receipts"."waybill_number" IS NOT NULL);