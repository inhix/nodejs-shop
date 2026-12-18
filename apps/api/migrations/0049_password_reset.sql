ALTER TABLE "users" ADD COLUMN "password_reset_token_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "password_reset_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "users_password_reset_token_hash_key" ON "users" USING btree ("password_reset_token_hash") WHERE "users"."password_reset_token_hash" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_password_reset_token_complete" CHECK (("users"."password_reset_token_hash" IS NULL) = ("users"."password_reset_expires_at" IS NULL));