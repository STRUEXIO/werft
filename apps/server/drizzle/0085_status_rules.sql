CREATE TABLE "status_rule" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"status_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref" text,
	"mode" text DEFAULT 'block' NOT NULL,
	"exception" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "status_rule" ADD CONSTRAINT "status_rule_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_rule" ADD CONSTRAINT "status_rule_project_id_status_id_task_status_project_id_id_fk" FOREIGN KEY ("project_id","status_id") REFERENCES "public"."task_status"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "status_rule_status_idx" ON "status_rule" USING btree ("project_id","status_id");