ALTER TABLE "task" ADD COLUMN "pinned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_status" ADD COLUMN "wip_limit" integer;