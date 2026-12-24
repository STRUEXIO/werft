ALTER TABLE "custom_field" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "link_role" ADD COLUMN "field_id" uuid;--> statement-breakpoint
ALTER TABLE "link_role" ADD CONSTRAINT "link_role_field_id_custom_field_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."custom_field"("id") ON DELETE cascade ON UPDATE no action;