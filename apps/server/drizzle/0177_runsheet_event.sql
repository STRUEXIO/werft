ALTER TABLE "run_sheet" ADD COLUMN "event_id" uuid;--> statement-breakpoint
ALTER TABLE "material_list" ADD COLUMN "event_id" uuid;--> statement-breakpoint
ALTER TABLE "run_sheet" ADD CONSTRAINT "run_sheet_event_id_project_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."project_event"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_list" ADD CONSTRAINT "material_list_event_id_project_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."project_event"("id") ON DELETE set null ON UPDATE no action;