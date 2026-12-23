CREATE TABLE "hidden_searches" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"query" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hidden_searches_query_unique" UNIQUE("query")
);
--> statement-breakpoint
CREATE TABLE "search_counts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"day" date NOT NULL,
	"locale" text NOT NULL,
	"query" text NOT NULL,
	"searches" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "search_counts_day_locale_query_unique" UNIQUE("day","locale","query"),
	CONSTRAINT "search_counts_locale_valid" CHECK ("search_counts"."locale" IN ('uk', 'en')),
	CONSTRAINT "search_counts_searches_positive" CHECK ("search_counts"."searches" > 0)
);
