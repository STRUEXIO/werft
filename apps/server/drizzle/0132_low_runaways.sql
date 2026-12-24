ALTER TABLE "user" ADD COLUMN "admin_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "policies" jsonb;