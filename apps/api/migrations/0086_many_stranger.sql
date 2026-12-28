-- The search columns are changed in place: dropping them, as generated, would drop their indexes.
ALTER TABLE "email_messages" DROP CONSTRAINT "email_messages_locale_valid";--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_locale_valid";--> statement-breakpoint
ALTER TABLE "search_counts" DROP CONSTRAINT "search_counts_locale_valid";--> statement-breakpoint
ALTER TABLE "support_messages" DROP CONSTRAINT "support_messages_locale_valid";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_locale_valid";--> statement-breakpoint
ALTER TABLE "products" ALTER COLUMN "search_vector" SET EXPRESSION AS (setweight(to_tsvector('simple', shop_unaccent(coalesce(name ->> 'uk', '') || ' ' || coalesce(name ->> 'en', '') || ' ' || coalesce(name ->> 'ru', ''))), 'A') || setweight(to_tsvector('simple', replace(slug, '-', ' ')), 'B') || setweight(to_tsvector('simple', shop_unaccent(coalesce(description ->> 'uk', '') || ' ' || coalesce(description ->> 'en', '') || ' ' || coalesce(description ->> 'ru', ''))), 'C'));--> statement-breakpoint
ALTER TABLE "products" ALTER COLUMN "search_name" SET EXPRESSION AS (lower(shop_unaccent(coalesce(name ->> 'uk', '') || ' ' || coalesce(name ->> 'en', '') || ' ' || coalesce(name ->> 'ru', '') || ' ' || replace(slug, '-', ' '))));--> statement-breakpoint
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_locale_valid" CHECK ("email_messages"."locale" IN ('uk', 'en', 'ru'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_locale_valid" CHECK ("orders"."locale" IN ('uk', 'en', 'ru'));--> statement-breakpoint
ALTER TABLE "search_counts" ADD CONSTRAINT "search_counts_locale_valid" CHECK ("search_counts"."locale" IN ('uk', 'en', 'ru'));--> statement-breakpoint
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_locale_valid" CHECK ("support_messages"."locale" IN ('uk', 'en', 'ru'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_locale_valid" CHECK ("users"."locale" IN ('uk', 'en', 'ru'));