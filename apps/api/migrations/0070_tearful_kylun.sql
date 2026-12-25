-- #425 N2, N11 (ADR 0035): `search_counts` keeps no time of day, so no `id` (a UUIDv7), and one
-- spelling of the apostrophe. Every count is kept. An API of the previous version still running
-- reads as before; what it counts is refused and lost, without an error for the customer.
--
-- Counts of a word written with `’` or `ʼ` join those with `'`. Hand-written: drizzle-kit cannot
-- know it. The statement sees the table as it was, so the rows it deletes cannot conflict.
WITH other AS (
	DELETE FROM "search_counts" WHERE "query" ~ '[\u2019\u02BC]' RETURNING *
)
INSERT INTO "search_counts" ("day", "locale", "query", "searches")
SELECT "day", "locale", regexp_replace("query", '[\u2019\u02BC]', '''', 'g'), sum("searches")
FROM other GROUP BY 1, 2, 3
ON CONFLICT ("day", "locale", "query")
DO UPDATE SET "searches" = "search_counts"."searches" + excluded."searches";--> statement-breakpoint
-- `id` first (drizzle-kit puts it later): a table cannot have two primary keys.
ALTER TABLE "search_counts" DROP COLUMN "id";--> statement-breakpoint
ALTER TABLE "search_counts" DROP COLUMN "created_at";--> statement-breakpoint
ALTER TABLE "search_counts" DROP COLUMN "updated_at";--> statement-breakpoint
ALTER TABLE "search_counts" DROP CONSTRAINT "search_counts_day_locale_query_unique";--> statement-breakpoint
ALTER TABLE "search_counts" ADD CONSTRAINT "search_counts_day_locale_query_pk" PRIMARY KEY("day","locale","query");
