CREATE TABLE "doc_asset" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"mime" text NOT NULL,
	"size" bigint NOT NULL,
	"storage_key" text NOT NULL,
	"uploader_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "doc_comment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"author_id" text,
	"body" text NOT NULL,
	"quote" text,
	"resolved_at" timestamp with time zone,
	"resolved_by" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "doc_content" (
	"page_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"doc_id" uuid NOT NULL,
	"state" "bytea" NOT NULL,
	"html" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "doc_contributor" (
	"project_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doc_contributor_page_id_user_id_pk" PRIMARY KEY("page_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "doc_page" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"parent_id" uuid,
	"title" text NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "doc_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"kind" text NOT NULL,
	"label" text,
	"state" "bytea" NOT NULL,
	"html" text NOT NULL,
	"text" text NOT NULL,
	"authors" text[] DEFAULT '{}' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "doc_asset_page_idx" ON "doc_asset" USING btree ("page_id");
--> statement-breakpoint
CREATE INDEX "doc_comment_page_idx" ON "doc_comment" USING btree ("page_id","created_at");
--> statement-breakpoint
CREATE INDEX "doc_comment_thread_idx" ON "doc_comment" USING btree ("thread_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "doc_page_project_id_idx" ON "doc_page" USING btree ("project_id","id");
--> statement-breakpoint
CREATE INDEX "doc_page_parent_idx" ON "doc_page" USING btree ("project_id","parent_id","position");
--> statement-breakpoint
CREATE UNIQUE INDEX "doc_version_number_idx" ON "doc_version" USING btree ("page_id","number");
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "page_id" uuid;
--> statement-breakpoint
ALTER TABLE "doc_asset" ADD CONSTRAINT "doc_asset_uploader_id_user_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_asset" ADD CONSTRAINT "doc_asset_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_comment" ADD CONSTRAINT "doc_comment_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_comment" ADD CONSTRAINT "doc_comment_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_comment" ADD CONSTRAINT "doc_comment_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_content" ADD CONSTRAINT "doc_content_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_contributor" ADD CONSTRAINT "doc_contributor_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_contributor" ADD CONSTRAINT "doc_contributor_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_page" ADD CONSTRAINT "doc_page_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_page" ADD CONSTRAINT "doc_page_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_page" ADD CONSTRAINT "doc_page_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_page" ADD CONSTRAINT "doc_page_project_id_parent_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","parent_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_version" ADD CONSTRAINT "doc_version_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "doc_version" ADD CONSTRAINT "doc_version_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE no action;
