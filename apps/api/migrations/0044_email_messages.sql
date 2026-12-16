CREATE TABLE "email_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"dedup_key" text NOT NULL,
	"template" text NOT NULL,
	"locale" text NOT NULL,
	"recipient_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"provider_message_id" text,
	"sent_at" timestamp with time zone,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_messages_locale_valid" CHECK ("email_messages"."locale" IN ('uk', 'en')),
	CONSTRAINT "email_messages_status_valid" CHECK ("email_messages"."status" IN ('pending', 'sent', 'failed')),
	CONSTRAINT "email_messages_recipient_hash_sha256" CHECK ("email_messages"."recipient_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "email_messages_sent_has_time" CHECK ("email_messages"."status" <> 'sent' OR "email_messages"."sent_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "email_messages_dedup_key_key" ON "email_messages" USING btree ("dedup_key");--> statement-breakpoint
CREATE INDEX "email_messages_recipient_hash_idx" ON "email_messages" USING btree ("recipient_hash");