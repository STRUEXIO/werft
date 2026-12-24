CREATE TABLE "form_pending" (
	"submission_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"form_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"email" text NOT NULL,
	"answers" jsonb NOT NULL,
	"item_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "intake_form" ADD COLUMN "verify_email" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "form_pending" ADD CONSTRAINT "form_pending_form_id_intake_form_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."intake_form"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_pending" ADD CONSTRAINT "form_pending_item_id_intake_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."intake_item"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_pending" ADD CONSTRAINT "form_pending_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "form_pending_token_idx" ON "form_pending" USING btree ("token_hash");