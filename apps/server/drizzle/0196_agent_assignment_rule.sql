ALTER TABLE "agent" ADD COLUMN "rule_revision" uuid;--> statement-breakpoint
ALTER TABLE "agent" ADD COLUMN "start_on_assign" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_run" ADD COLUMN "automatic" boolean DEFAULT false NOT NULL;