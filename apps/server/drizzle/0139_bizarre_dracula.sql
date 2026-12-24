ALTER TABLE "instance_settings" ADD COLUMN "oauth_apps" jsonb;--> statement-breakpoint
ALTER TABLE "project_webhook" ADD COLUMN "format" text DEFAULT 'werft' NOT NULL;--> statement-breakpoint
ALTER TABLE "work_pattern" ADD COLUMN "from_calendar" boolean DEFAULT true NOT NULL;