ALTER TABLE "categories" ADD COLUMN "image_key" text;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_image_key_unique" UNIQUE("image_key");