CREATE TABLE "doc_link_contributor" (
	"project_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"name" text NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doc_link_contributor_page_id_name_pk" PRIMARY KEY("page_id","name")
);
--> statement-breakpoint
ALTER TABLE "doc_page" ADD COLUMN "updated_by_link" text;--> statement-breakpoint
ALTER TABLE "share_access" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "share_link" ADD COLUMN "edit" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "doc_link_contributor" ADD CONSTRAINT "doc_link_contributor_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE no action;