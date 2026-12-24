CREATE TABLE "project_pin" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"pinned_by" text,
	"pinned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_pin_project_id_kind_target_id_pk" PRIMARY KEY("project_id","kind","target_id")
);
--> statement-breakpoint
ALTER TABLE "project_pin" ADD CONSTRAINT "project_pin_pinned_by_user_id_fk" FOREIGN KEY ("pinned_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_pin" ADD CONSTRAINT "project_pin_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_pin_target_idx" ON "project_pin" USING btree ("target_id");