CREATE TABLE "talk_decision" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"text" text NOT NULL,
	"decided_by" text,
	"ref_kind" text,
	"ref_id" uuid,
	"ref_title" text,
	"ref_version_id" uuid,
	"ref_version_number" integer,
	"task_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "talk_topic" ADD COLUMN "decision_needed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "talk_decision" ADD CONSTRAINT "talk_decision_topic_id_talk_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."talk_topic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talk_decision" ADD CONSTRAINT "talk_decision_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talk_decision" ADD CONSTRAINT "talk_decision_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "talk_decision_topic_idx" ON "talk_decision" USING btree ("topic_id","created_at");--> statement-breakpoint
CREATE INDEX "talk_decision_ref_idx" ON "talk_decision" USING btree ("ref_id");