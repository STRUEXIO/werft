CREATE TABLE "area" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"color" text,
	"position" text COLLATE "C" NOT NULL,
	"visibility" text DEFAULT 'project' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "area_member" (
	"area_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "area_member_area_id_user_id_pk" PRIMARY KEY("area_id","user_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "area_project_id_idx" ON "area" USING btree ("project_id","id");
--> statement-breakpoint
CREATE INDEX "area_parent_idx" ON "area" USING btree ("project_id","parent_id","position");
--> statement-breakpoint
CREATE INDEX "area_member_user_idx" ON "area_member" USING btree ("project_id","user_id");
--> statement-breakpoint
ALTER TABLE "folder" ADD COLUMN "area_id" uuid;
--> statement-breakpoint
ALTER TABLE "doc_page" ADD COLUMN "area_id" uuid;
--> statement-breakpoint
ALTER TABLE "talk_topic" ADD COLUMN "area_id" uuid;
--> statement-breakpoint
ALTER TABLE "area" ADD CONSTRAINT "area_parent_id_area_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."area"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "area" ADD CONSTRAINT "area_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "area" ADD CONSTRAINT "area_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "area_member" ADD CONSTRAINT "area_member_area_id_area_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."area"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "area_member" ADD CONSTRAINT "area_member_project_id_user_id_project_member_project_id_user_id_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."project_member"("project_id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "task_list" ADD CONSTRAINT "task_list_area_id_area_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."area"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "folder" ADD CONSTRAINT "folder_area_id_area_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."area"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_page" ADD CONSTRAINT "doc_page_area_id_area_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."area"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_topic" ADD CONSTRAINT "talk_topic_area_id_area_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."area"("id") ON DELETE set null ON UPDATE no action;
