ALTER TABLE "file_version" ADD COLUMN "link_check" jsonb;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "link_lookup" boolean DEFAULT false NOT NULL;