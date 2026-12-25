-- #484: a version per stock row, and an index for the foreign key to the discount code.
-- An API of the previous version still running works on: it does not name the column, and every
-- row has 1. Until it has stopped, its changes do not raise the version.
-- `stock_levels` first, as checkout locks the two tables: the other way round could deadlock.
ALTER TABLE "stock_levels" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX "discount_redemptions_discount_code_id_idx" ON "discount_redemptions" USING btree ("discount_code_id");--> statement-breakpoint
ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_version_positive" CHECK ("stock_levels"."version" > 0);