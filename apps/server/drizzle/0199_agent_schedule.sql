ALTER TABLE "agent_run" ADD COLUMN "scheduled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "task_agent" ADD COLUMN "next_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_agent" ADD COLUMN "scheduled_by" text;--> statement-breakpoint
ALTER TABLE "task_agent" ADD COLUMN "skipped" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "task_agent_due_idx" ON "task_agent" USING btree ("next_start") WHERE "task_agent"."next_start" is not null;