CREATE TABLE "plan_module_release" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"library_id" uuid NOT NULL,
	"source_project_id" uuid,
	"source_key" text NOT NULL,
	"number" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plan_module_release" ADD CONSTRAINT "plan_module_release_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_module_release" ADD CONSTRAINT "plan_module_release_source_project_id_project_id_fk" FOREIGN KEY ("source_project_id") REFERENCES "public"."project"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_module_release_revision_uq" ON "plan_module_release" USING btree ("workspace_id","library_id","number");--> statement-breakpoint
CREATE INDEX "plan_module_release_workspace_idx" ON "plan_module_release" USING btree ("workspace_id");