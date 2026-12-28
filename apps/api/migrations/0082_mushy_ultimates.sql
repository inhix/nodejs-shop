CREATE TABLE "order_staff_notes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"text" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_staff_notes_text_present" CHECK ("order_staff_notes"."text" IS NULL OR btrim("order_staff_notes"."text") <> ''),
	CONSTRAINT "order_staff_notes_deleted_without_text" CHECK (("order_staff_notes"."text" IS NULL) = ("order_staff_notes"."deleted_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "order_staff_notes" ADD CONSTRAINT "order_staff_notes_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_staff_notes" ADD CONSTRAINT "order_staff_notes_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_staff_notes_order_id_created_at_idx" ON "order_staff_notes" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "order_staff_notes_author_id_idx" ON "order_staff_notes" USING btree ("author_id");