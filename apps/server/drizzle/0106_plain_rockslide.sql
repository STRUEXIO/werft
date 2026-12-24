ALTER TABLE "area" ADD COLUMN "owner_id" text;--> statement-breakpoint
ALTER TABLE "area" ADD CONSTRAINT "area_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "area_private_owner_idx" ON "area" USING btree ("project_id","owner_id") WHERE "area"."visibility" = 'private';--> statement-breakpoint
-- ADR 0210: private Bereiche liegen immer auf der obersten Ebene und haben beim Anlegen einen Besitzer
ALTER TABLE "area" ADD CONSTRAINT "area_private_top_level" CHECK ("visibility" <> 'private' OR "parent_id" IS NULL);
