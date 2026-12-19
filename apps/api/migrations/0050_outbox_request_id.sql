ALTER TABLE "outbox_events" ADD COLUMN "request_id" text;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD COLUMN "traceparent" text;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_request_id_format" CHECK ("outbox_events"."request_id" ~ '^[A-Za-z0-9._-]{1,128}$');--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_traceparent_format" CHECK ("outbox_events"."traceparent" IS NULL OR ("outbox_events"."traceparent" ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$' AND "outbox_events"."request_id" IS NOT NULL));