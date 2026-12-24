CREATE TABLE "link_role" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"contact_id" uuid,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"role" text NOT NULL,
	"contribution" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "link_role" ADD CONSTRAINT "link_role_contact_id_project_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."project_contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_role" ADD CONSTRAINT "link_role_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_role" ADD CONSTRAINT "link_role_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "link_role_target_idx" ON "link_role" USING btree ("project_id","target_id");--> statement-breakpoint
CREATE INDEX "link_role_contact_idx" ON "link_role" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "link_role_pair_role_uq" ON "link_role" USING btree ("project_id","contact_id","target_id",lower("role"));