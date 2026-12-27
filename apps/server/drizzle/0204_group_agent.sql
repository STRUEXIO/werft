ALTER TABLE "messenger_message" ADD COLUMN "agent_name" text;--> statement-breakpoint
ALTER TABLE "messenger_message" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "messenger_message" ADD COLUMN "agent_job" uuid;--> statement-breakpoint
ALTER TABLE "messenger_message" ADD COLUMN "agent_state" text;--> statement-breakpoint
ALTER TABLE "messenger_message" ADD COLUMN "agent_deadline" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messenger_message" ADD COLUMN "group_version" integer;--> statement-breakpoint
CREATE INDEX "messenger_agent_queue" ON "messenger_message" USING btree ("agent_id","agent_state","created_at") WHERE "messenger_message"."agent_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "messenger_agent_job" ON "messenger_message" USING btree ("agent_job") WHERE "messenger_message"."agent_job" is not null;