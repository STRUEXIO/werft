CREATE TABLE "talk_attachment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"uploader_id" text,
	"target_id" uuid,
	"target_kind" text,
	"name" text NOT NULL,
	"mime" text NOT NULL,
	"size" bigint NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "talk_post" ADD COLUMN "body_doc" jsonb;--> statement-breakpoint
ALTER TABLE "talk_topic" ADD COLUMN "body_doc" jsonb;--> statement-breakpoint
ALTER TABLE "talk_attachment" ADD CONSTRAINT "talk_attachment_uploader_id_user_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talk_attachment" ADD CONSTRAINT "talk_attachment_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "talk_attachment_target_idx" ON "talk_attachment" USING btree ("project_id","target_id");