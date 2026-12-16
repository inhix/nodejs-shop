ALTER TABLE "shipments" DROP CONSTRAINT "shipments_status_valid";--> statement-breakpoint
ALTER TABLE "shipments" DROP CONSTRAINT "shipments_created_has_waybill";--> statement-breakpoint
DROP INDEX "shipments_one_live_per_order";--> statement-breakpoint
CREATE UNIQUE INDEX "shipments_one_live_per_order" ON "shipments" USING btree ("order_id") WHERE "shipments"."status" NOT IN ('failed', 'cancelled');--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_waybill_only_when_created" CHECK ("shipments"."waybill_number" IS NULL OR "shipments"."status" IN ('created', 'cancelled'));--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_status_valid" CHECK ("shipments"."status" IN ('queued', 'creating', 'created', 'failed', 'cancelled'));--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_created_has_waybill" CHECK ("shipments"."status" <> 'created' OR "shipments"."waybill_number" IS NOT NULL);