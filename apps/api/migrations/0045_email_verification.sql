ALTER TABLE "users" ADD COLUMN "email_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_verification_token_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_verification_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_verification_token_hash_key" ON "users" USING btree ("email_verification_token_hash") WHERE "users"."email_verification_token_hash" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_email_verification_token_complete" CHECK (("users"."email_verification_token_hash" IS NULL) = ("users"."email_verification_expires_at" IS NULL));