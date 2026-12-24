ALTER TABLE "notify_pref" ADD COLUMN "admin_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notify_pref" ADD COLUMN "admin_set_by" text;--> statement-breakpoint
ALTER TABLE "notify_pref" ADD CONSTRAINT "notify_pref_admin_set_by_user_id_fk" FOREIGN KEY ("admin_set_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;