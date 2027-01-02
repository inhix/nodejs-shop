CREATE TABLE "support_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"message_id" uuid,
	"assignee_id" uuid,
	"done_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_requests_message_id_unique" UNIQUE("message_id"),
	CONSTRAINT "support_requests_kind_valid" CHECK ("support_requests"."kind" IN ('message')),
	CONSTRAINT "support_requests_status_valid" CHECK ("support_requests"."status" IN ('waiting', 'taken', 'done')),
	CONSTRAINT "support_requests_message_of_kind" CHECK (("support_requests"."kind" = 'message') = ("support_requests"."message_id" IS NOT NULL)),
	CONSTRAINT "support_requests_assignee_of_status" CHECK (CASE "support_requests"."status"
        WHEN 'waiting' THEN "support_requests"."assignee_id" IS NULL
        WHEN 'taken' THEN "support_requests"."assignee_id" IS NOT NULL
        ELSE true
      END),
	CONSTRAINT "support_requests_done_at_when_done" CHECK (("support_requests"."status" = 'done') = ("support_requests"."done_at" IS NOT NULL)),
	CONSTRAINT "support_requests_version_positive" CHECK ("support_requests"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "support_requests" ADD CONSTRAINT "support_requests_message_id_support_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."support_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_requests" ADD CONSTRAINT "support_requests_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_requests_open_idx" ON "support_requests" USING btree ("id") WHERE "support_requests"."status" <> 'done';--> statement-breakpoint
CREATE INDEX "support_requests_done_idx" ON "support_requests" USING btree ("id") WHERE "support_requests"."status" = 'done';--> statement-breakpoint
CREATE INDEX "support_requests_assignee_id_idx" ON "support_requests" USING btree ("assignee_id");--> statement-breakpoint
-- Messages from before requests had a page were answered from the mailbox.
INSERT INTO "support_requests" ("id", "kind", "status", "message_id", "done_at", "created_at")
SELECT "id", 'message', 'done', "id", "created_at", "created_at" FROM "support_messages";
