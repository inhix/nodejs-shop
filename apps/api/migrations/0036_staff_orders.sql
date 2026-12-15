ALTER TABLE "order_status_history" ADD COLUMN "note" text;--> statement-breakpoint
CREATE INDEX "orders_created_at_id_idx" ON "orders" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "orders_status_created_at_id_idx" ON "orders" USING btree ("status","created_at","id");--> statement-breakpoint
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_note_present" CHECK ("order_status_history"."note" IS NULL OR btrim("order_status_history"."note") <> '');