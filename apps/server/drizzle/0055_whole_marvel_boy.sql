CREATE TABLE "approval_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"title" text NOT NULL,
	"version_id" uuid,
	"version_number" integer,
	"steps" jsonb NOT NULL,
	"current_step" integer DEFAULT 0 NOT NULL,
	"state" text DEFAULT 'running' NOT NULL,
	"message" text,
	"due_date" date,
	"follow_up" text,
	"follow_task_id" uuid,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "approval" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "approval" ADD COLUMN "step_index" integer;--> statement-breakpoint
ALTER TABLE "approval_run" ADD CONSTRAINT "approval_run_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_run" ADD CONSTRAINT "approval_run_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_run_target_idx" ON "approval_run" USING btree ("target_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "approval_run_running_idx" ON "approval_run" USING btree ("target_id") WHERE "approval_run"."state" = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX "approval_run_step_approver_idx" ON "approval" USING btree ("run_id","step_index","approver_id") WHERE "approval"."run_id" is not null and "approval"."state" = 'pending';