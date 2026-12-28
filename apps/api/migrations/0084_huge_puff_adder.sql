CREATE TABLE "details_templates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"fields" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "details_templates_fields_array" CHECK (jsonb_typeof("details_templates"."fields") = 'array'),
	CONSTRAINT "details_templates_version_positive" CHECK ("details_templates"."version" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "details_templates_name_unique" ON "details_templates" USING btree (lower("name"));