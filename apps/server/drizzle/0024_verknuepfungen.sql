CREATE TABLE "content_link" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"a_kind" text NOT NULL,
	"a_id" uuid NOT NULL,
	"b_kind" text NOT NULL,
	"b_id" uuid NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_link_project_id_a_kind_a_id_b_kind_b_id_pk" PRIMARY KEY("project_id","a_kind","a_id","b_kind","b_id")
);
--> statement-breakpoint
ALTER TABLE "content_link" ADD CONSTRAINT "content_link_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_link" ADD CONSTRAINT "content_link_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_link_a_idx" ON "content_link" USING btree ("a_id");--> statement-breakpoint
CREATE INDEX "content_link_b_idx" ON "content_link" USING btree ("b_id");