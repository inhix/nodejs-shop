ALTER TABLE "shipments" DROP CONSTRAINT "shipments_status_valid";--> statement-breakpoint
ALTER TABLE "shipments" DROP CONSTRAINT "shipments_created_has_waybill";--> statement-breakpoint
ALTER TABLE "shipments" DROP CONSTRAINT "shipments_waybill_only_when_created";--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "return_waybill_number" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "carrier_status_code" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "carrier_status" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "last_tracked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "tracking_stopped_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "shipments_tracking_idx" ON "shipments" USING btree ("last_tracked_at") WHERE "shipments"."status" IN ('created', 'in_transit', 'arrived', 'returning') AND "shipments"."tracking_stopped_at" IS NULL;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_status_valid" CHECK ("shipments"."status" IN ('queued', 'creating', 'created', 'failed', 'cancelled', 'in_transit', 'arrived', 'delivered', 'returning', 'returned', 'lost'));--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_created_has_waybill" CHECK ("shipments"."status" IN ('queued', 'creating', 'failed', 'cancelled') OR "shipments"."waybill_number" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_waybill_only_when_created" CHECK ("shipments"."waybill_number" IS NULL OR "shipments"."status" IN ('created', 'cancelled', 'in_transit', 'arrived', 'delivered', 'returning', 'returned', 'lost'));