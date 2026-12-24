CREATE TABLE "file_comment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"version_id" uuid,
	"version_number" integer NOT NULL,
	"parent_id" uuid,
	"author_id" text,
	"body" text NOT NULL,
	"anchor" jsonb,
	"state" text DEFAULT 'open' NOT NULL,
	"resolved_by" text,
	"resolved_at" timestamp with time zone,
	"task_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "file_seen" (
	"user_id" text NOT NULL,
	"file_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_seen_user_id_file_id_pk" PRIMARY KEY("user_id","file_id")
);
--> statement-breakpoint
ALTER TABLE "file_comment" ADD CONSTRAINT "file_comment_version_id_file_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."file_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_comment" ADD CONSTRAINT "file_comment_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_comment" ADD CONSTRAINT "file_comment_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_comment" ADD CONSTRAINT "file_comment_project_id_file_id_file_project_id_id_fk" FOREIGN KEY ("project_id","file_id") REFERENCES "public"."file"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_seen" ADD CONSTRAINT "file_seen_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_seen" ADD CONSTRAINT "file_seen_project_id_file_id_file_project_id_id_fk" FOREIGN KEY ("project_id","file_id") REFERENCES "public"."file"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_comment_file_idx" ON "file_comment" USING btree ("file_id","created_at");--> statement-breakpoint
CREATE INDEX "file_comment_open_idx" ON "file_comment" USING btree ("project_id") WHERE parent_id is null and state = 'open' and deleted_at is null;