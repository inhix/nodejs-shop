CREATE TABLE "product_reviews" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"product_id" uuid NOT NULL,
	"user_id" uuid,
	"order_id" uuid,
	"email" text,
	"author_name" text,
	"author_key" text NOT NULL,
	"rating" smallint NOT NULL,
	"text" text NOT NULL,
	"locale" text NOT NULL,
	"verified" boolean NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"refusal_reason" text,
	"reply" text,
	"replied_at" timestamp with time zone,
	"moderated_by" uuid,
	"moderated_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_reviews_rating_valid" CHECK ("product_reviews"."rating" BETWEEN 1 AND 5),
	CONSTRAINT "product_reviews_email_normalized" CHECK ("product_reviews"."email" = lower("product_reviews"."email") AND "product_reviews"."email" ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
	CONSTRAINT "product_reviews_locale_valid" CHECK ("product_reviews"."locale" IN ('uk', 'en', 'ru')),
	CONSTRAINT "product_reviews_status_valid" CHECK ("product_reviews"."status" IN ('pending', 'approved', 'refused')),
	CONSTRAINT "product_reviews_refusal_reason_valid" CHECK ("product_reviews"."refusal_reason" IN ('spam', 'offensive', 'not_about_product', 'personal_data', 'other')),
	CONSTRAINT "product_reviews_refusal_has_reason" CHECK (("product_reviews"."status" = 'refused') = ("product_reviews"."refusal_reason" IS NOT NULL)),
	CONSTRAINT "product_reviews_reply_has_time" CHECK (("product_reviews"."reply" IS NULL) = ("product_reviews"."replied_at" IS NULL)),
	CONSTRAINT "product_reviews_verified_has_order" CHECK ("product_reviews"."order_id" IS NULL OR "product_reviews"."verified"),
	CONSTRAINT "product_reviews_version_positive" CHECK ("product_reviews"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "review_photos" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"review_id" uuid NOT NULL,
	"upload_key" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"key" text,
	"published" boolean DEFAULT false NOT NULL,
	"sort_order" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_photos_upload_key_unique" UNIQUE("upload_key"),
	CONSTRAINT "review_photos_key_unique" UNIQUE("key"),
	CONSTRAINT "review_photos_state_valid" CHECK ("review_photos"."state" IN ('waiting', 'ready', 'unreadable')),
	CONSTRAINT "review_photos_ready_has_key" CHECK (("review_photos"."state" = 'ready') = ("review_photos"."key" IS NOT NULL)),
	CONSTRAINT "review_photos_published_is_ready" CHECK (NOT "review_photos"."published" OR "review_photos"."state" = 'ready')
);
--> statement-breakpoint
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_moderated_by_users_id_fk" FOREIGN KEY ("moderated_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_photos" ADD CONSTRAINT "review_photos_review_id_product_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."product_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "product_reviews_one_pending" ON "product_reviews" USING btree ("product_id","author_key") WHERE "product_reviews"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "product_reviews_one_approved" ON "product_reviews" USING btree ("product_id","author_key") WHERE "product_reviews"."status" = 'approved';--> statement-breakpoint
CREATE INDEX "product_reviews_product_idx" ON "product_reviews" USING btree ("product_id","status","id");--> statement-breakpoint
CREATE INDEX "product_reviews_status_idx" ON "product_reviews" USING btree ("status","id");--> statement-breakpoint
CREATE INDEX "product_reviews_user_idx" ON "product_reviews" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "product_reviews_order_idx" ON "product_reviews" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "product_reviews_moderated_by_idx" ON "product_reviews" USING btree ("moderated_by");--> statement-breakpoint
CREATE INDEX "product_reviews_email_idx" ON "product_reviews" USING btree ("email");--> statement-breakpoint
CREATE INDEX "review_photos_review_idx" ON "review_photos" USING btree ("review_id","sort_order");