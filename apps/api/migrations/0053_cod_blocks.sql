CREATE TABLE "cod_blocks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"phone" text,
	"user_id" uuid,
	"reason" text NOT NULL,
	"created_by" uuid NOT NULL,
	"lifted_at" timestamp with time zone,
	"lifted_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cod_blocks_phone_or_user" CHECK (("cod_blocks"."phone" IS NULL) <> ("cod_blocks"."user_id" IS NULL)),
	CONSTRAINT "cod_blocks_phone_e164" CHECK ("cod_blocks"."phone" IS NULL OR "cod_blocks"."phone" ~ '^\+380\d{9}$'),
	CONSTRAINT "cod_blocks_lifted_together" CHECK (("cod_blocks"."lifted_at" IS NULL) = ("cod_blocks"."lifted_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "cod_blocks" ADD CONSTRAINT "cod_blocks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cod_blocks" ADD CONSTRAINT "cod_blocks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cod_blocks" ADD CONSTRAINT "cod_blocks_lifted_by_users_id_fk" FOREIGN KEY ("lifted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cod_blocks_active_phone_key" ON "cod_blocks" USING btree ("phone") WHERE "cod_blocks"."lifted_at" IS NULL AND "cod_blocks"."phone" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "cod_blocks_active_user_key" ON "cod_blocks" USING btree ("user_id") WHERE "cod_blocks"."lifted_at" IS NULL AND "cod_blocks"."user_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "cod_blocks_user_id_idx" ON "cod_blocks" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "cod_blocks_created_by_idx" ON "cod_blocks" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "cod_blocks_lifted_by_idx" ON "cod_blocks" USING btree ("lifted_by");