-- Every variant has exactly one stock row (#77). Variants created before the API started
-- creating it get one with nothing on hand. Running it again changes nothing.
INSERT INTO "stock_levels" ("variant_id")
SELECT "id" FROM "product_variants"
ON CONFLICT ("variant_id") DO NOTHING;
