CREATE TABLE "photo_sizes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"original_key" text NOT NULL,
	"widths" integer[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photo_sizes_original_key_unique" UNIQUE("original_key"),
	CONSTRAINT "photo_sizes_widths_positive" CHECK (0 < ALL("photo_sizes"."widths"))
);
