CREATE TABLE "support_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"message" text NOT NULL,
	"order_number" bigint,
	"locale" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_messages_locale_valid" CHECK ("support_messages"."locale" IN ('uk', 'en')),
	CONSTRAINT "support_messages_order_number_positive" CHECK ("support_messages"."order_number" > 0)
);
