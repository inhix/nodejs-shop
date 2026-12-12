DROP INDEX "orders_payment_due_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "payments_one_cod_per_order" ON "payments" USING btree ("order_id") WHERE "payments"."method" = 'cod';--> statement-breakpoint
CREATE INDEX "orders_payment_due_idx" ON "orders" USING btree ("payment_due_at","id") WHERE "orders"."status" = 'pending_payment';--> statement-breakpoint
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_outcome_has_payment" CHECK ("payment_events"."outcome" = 'ignored' OR "payment_events"."payment_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_card_shape" CHECK (("payments"."method" = 'card' AND "payments"."idempotency_key" IS NOT NULL AND "payments"."expires_at" IS NOT NULL) OR ("payments"."method" = 'cod' AND "payments"."idempotency_key" IS NULL AND "payments"."expires_at" IS NULL));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_action_has_ref" CHECK ("payments"."payment_action" IS NULL OR "payments"."provider_ref" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_action_object" CHECK ("payments"."payment_action" IS NULL OR jsonb_typeof("payments"."payment_action") = 'object');--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_settled_only_succeeded" CHECK ("payments"."settled_at" IS NULL OR "payments"."status" = 'succeeded');