ALTER TABLE "project_member" ADD COLUMN "guest_tools" text[];--> statement-breakpoint
ALTER TABLE "project_link" ADD COLUMN "whole_project" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "project_link" ADD COLUMN "area_ids" uuid[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_link" ADD COLUMN "tools" text[];