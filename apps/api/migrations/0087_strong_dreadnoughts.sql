CREATE TABLE "page_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"page" text NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"outdated" text[] NOT NULL,
	"author_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_versions_page_valid" CHECK ("page_versions"."page" IN ('home', 'delivery-payment', 'returns', 'contacts', 'offer', 'privacy')),
	CONSTRAINT "page_versions_version_positive" CHECK ("page_versions"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "shop_settings" DROP CONSTRAINT "shop_settings_key_valid";--> statement-breakpoint
ALTER TABLE "page_versions" ADD CONSTRAINT "page_versions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "page_versions_page_version_key" ON "page_versions" USING btree ("page","version");--> statement-breakpoint
CREATE INDEX "page_versions_author_id_idx" ON "page_versions" USING btree ("author_id");--> statement-breakpoint
ALTER TABLE "shop_settings" ADD CONSTRAINT "shop_settings_key_valid" CHECK ("shop_settings"."key" IN ('contact_links', 'languages_off', 'contact_details'));