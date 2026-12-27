ALTER TABLE "photo_sizes" ADD COLUMN "started_at" timestamp with time zone;
--> statement-breakpoint
-- The copies are now sized by the shorter side (#686): without a row the job makes them again.
DELETE FROM "photo_sizes";
