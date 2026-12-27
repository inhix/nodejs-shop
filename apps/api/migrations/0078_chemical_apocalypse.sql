CREATE TABLE "shop_settings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shop_settings_key_valid" CHECK ("shop_settings"."key" IN ('contact_links')),
	CONSTRAINT "shop_settings_value_present" CHECK (jsonb_typeof("shop_settings"."value") <> 'null'),
	CONSTRAINT "shop_settings_version_positive" CHECK ("shop_settings"."version" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "shop_settings_key_key" ON "shop_settings" USING btree ("key");