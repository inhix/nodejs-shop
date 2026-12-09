CREATE TABLE "outbox_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"event_type" text NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbox_events_type_format" CHECK ("outbox_events"."event_type" ~ '^[a-z][a-z_]*\.[a-z][a-z_]*$'),
	CONSTRAINT "outbox_events_aggregate_type_format" CHECK ("outbox_events"."aggregate_type" ~ '^[a-z][a-z_]*$'),
	CONSTRAINT "outbox_events_payload_object" CHECK (jsonb_typeof("outbox_events"."payload") = 'object')
);
--> statement-breakpoint
CREATE INDEX "outbox_events_unpublished_idx" ON "outbox_events" USING btree ("created_at","id") WHERE "outbox_events"."published_at" is null;--> statement-breakpoint
CREATE INDEX "outbox_events_published_idx" ON "outbox_events" USING btree ("published_at") WHERE "outbox_events"."published_at" is not null;