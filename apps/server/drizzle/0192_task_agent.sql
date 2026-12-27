CREATE TABLE "task_agent" (
	"task_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "task_agent" ADD CONSTRAINT "task_agent_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_agent" ADD CONSTRAINT "task_agent_workspace_id_project_id_agent_id_agent_workspace_id_project_id_id_fk" FOREIGN KEY ("workspace_id","project_id","agent_id") REFERENCES "public"."agent"("workspace_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_agent_agent_idx" ON "task_agent" USING btree ("agent_id");