ALTER TABLE "agent_run" ADD COLUMN "source_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_run" ADD COLUMN "source_version" integer;--> statement-breakpoint
ALTER TABLE "agent_run" ADD COLUMN "draft_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_source_once" ON "agent_run" USING btree ("source_id","source_version");