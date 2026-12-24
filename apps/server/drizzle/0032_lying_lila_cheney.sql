CREATE TABLE "talk_result" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"text" text NOT NULL,
	"post_id" uuid,
	"cleared" boolean DEFAULT false NOT NULL,
	"set_by" text,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "talk_result" ADD CONSTRAINT "talk_result_topic_id_talk_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."talk_topic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talk_result" ADD CONSTRAINT "talk_result_set_by_user_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talk_result" ADD CONSTRAINT "talk_result_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "talk_result_topic_idx" ON "talk_result" USING btree ("topic_id","set_at");