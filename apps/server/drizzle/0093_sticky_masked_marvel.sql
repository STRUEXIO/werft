ALTER TABLE "share_link" ADD COLUMN "task_scope" jsonb;--> statement-breakpoint
ALTER TABLE "share_link" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;