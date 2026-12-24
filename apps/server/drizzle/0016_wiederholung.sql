ALTER TABLE "task" ADD COLUMN "milestone" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "repeat" jsonb;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "repeat_spawned" boolean DEFAULT false NOT NULL;