ALTER TABLE "doc_asset" DROP CONSTRAINT "doc_asset_project_id_page_id_doc_page_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "doc_comment" DROP CONSTRAINT "doc_comment_project_id_page_id_doc_page_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "doc_content" DROP CONSTRAINT "doc_content_project_id_page_id_doc_page_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "doc_contributor" DROP CONSTRAINT "doc_contributor_project_id_page_id_doc_page_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "doc_link_contributor" DROP CONSTRAINT "doc_link_contributor_project_id_page_id_doc_page_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "doc_version" DROP CONSTRAINT "doc_version_project_id_page_id_doc_page_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "doc_asset" ADD CONSTRAINT "doc_asset_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "doc_comment" ADD CONSTRAINT "doc_comment_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "doc_content" ADD CONSTRAINT "doc_content_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "doc_contributor" ADD CONSTRAINT "doc_contributor_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "doc_link_contributor" ADD CONSTRAINT "doc_link_contributor_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "doc_version" ADD CONSTRAINT "doc_version_project_id_page_id_doc_page_project_id_id_fk" FOREIGN KEY ("project_id","page_id") REFERENCES "public"."doc_page"("project_id","id") ON DELETE cascade ON UPDATE cascade;