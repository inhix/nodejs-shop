ALTER TABLE "orders" ADD COLUMN "customer_last_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "customer_first_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "customer_paternal_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "pickup_point_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "delivery_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_pickup_point_id_pickup_points_id_fk" FOREIGN KEY ("pickup_point_id") REFERENCES "public"."pickup_points"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_pickup_point_id_idx" ON "orders" USING btree ("pickup_point_id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_paternal_name_present" CHECK ("orders"."customer_paternal_name" IS NULL OR btrim("orders"."customer_paternal_name") <> '');--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_complete" CHECK (("orders"."pickup_point_id" IS NULL) = ("orders"."delivery_snapshot" IS NULL));--> statement-breakpoint
-- #245, decision 1: split the one name of existing orders (test and sandbox data only): the
-- first word becomes the given name, the rest the surname; a single word fills both.
UPDATE "orders" SET
	"customer_first_name" = split_part(btrim("customer_name"), ' ', 1),
	"customer_last_name" = CASE
		WHEN position(' ' IN btrim("customer_name")) > 0
			THEN btrim(substr(btrim("customer_name"), position(' ' IN btrim("customer_name")) + 1))
		ELSE btrim("customer_name")
	END;
