ALTER TABLE "orders" DROP CONSTRAINT "orders_customer_name_present";--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "customer_last_name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "customer_first_name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" DROP COLUMN "customer_name";--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_last_name_present" CHECK (btrim("orders"."customer_last_name") <> '');--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_first_name_present" CHECK (btrim("orders"."customer_first_name") <> '');