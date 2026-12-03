-- Product search (#82). Postgres has no Ukrainian text search configuration, so search uses
-- the `simple` configuration (whole words), `unaccent`, and `pg_trgm` for word endings and
-- typos. Both extensions ship with Postgres and are available on RDS.
CREATE EXTENSION IF NOT EXISTS "pg_trgm";
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS "unaccent";
--> statement-breakpoint
-- `unaccent()` is only STABLE (its dictionary could change), so it cannot be used in a
-- generated column or an index. This wrapper names the dictionary explicitly and is declared
-- IMMUTABLE, the usual workaround.
CREATE FUNCTION "shop_unaccent"(text) RETURNS text
	LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
	AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;
