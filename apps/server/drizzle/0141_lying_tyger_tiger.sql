CREATE TABLE "task_jira_link" (
	"task_id" uuid NOT NULL,
	"key" text NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"summary" text,
	"status" text,
	"category" text,
	"fetched_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_jira_link_task_id_key_pk" PRIMARY KEY("task_id","key")
);
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "jira" jsonb;--> statement-breakpoint
ALTER TABLE "task_jira_link" ADD CONSTRAINT "task_jira_link_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_jira_link" ADD CONSTRAINT "task_jira_link_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_jira_link" ADD CONSTRAINT "task_jira_link_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "task_jira_link_project_idx" ON "task_jira_link" USING btree ("project_id");