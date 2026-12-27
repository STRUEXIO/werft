CREATE TABLE "agent" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code_hash" text,
	"expires" timestamp with time zone NOT NULL,
	"device" text,
	"credential" text,
	"confirmed" timestamp with time zone,
	"revoked" timestamp with time zone,
	"heartbeat" timestamp with time zone,
	CONSTRAINT "agent_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "agent_credential_unique" UNIQUE("credential")
);
--> statement-breakpoint
CREATE TABLE "agent_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"requested_by" text NOT NULL,
	"version" integer NOT NULL,
	"state" text NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"lease" timestamp with time zone,
	"question" text,
	"answer" text,
	"comment_id" uuid,
	"attachment_id" uuid,
	"digest" text,
	"created" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_workspace" (
	"workspace_id" uuid PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_project_id" ON "agent" USING btree ("workspace_id","project_id","id");--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_workspace_id_project_id_agent_id_agent_workspace_id_project_id_id_fk" FOREIGN KEY ("workspace_id","project_id","agent_id") REFERENCES "public"."agent"("workspace_id","project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_workspace" ADD CONSTRAINT "agent_workspace_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_active_task" ON "agent_run" USING btree ("project_id","task_id") WHERE "agent_run"."state" in ('queued','running','waiting','review');--> statement-breakpoint
CREATE INDEX "agent_work" ON "agent_run" USING btree ("agent_id","state","created");