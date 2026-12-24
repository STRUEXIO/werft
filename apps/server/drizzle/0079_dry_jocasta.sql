ALTER TABLE "file_comment" DROP CONSTRAINT "file_comment_project_id_file_id_file_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "file_link" DROP CONSTRAINT "file_link_project_id_file_id_file_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "file_seen" DROP CONSTRAINT "file_seen_project_id_file_id_file_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "file_version" DROP CONSTRAINT "file_version_project_id_file_id_file_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "file_comment" ADD CONSTRAINT "file_comment_project_id_file_id_file_project_id_id_fk" FOREIGN KEY ("project_id","file_id") REFERENCES "public"."file"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file_link" ADD CONSTRAINT "file_link_project_id_file_id_file_project_id_id_fk" FOREIGN KEY ("project_id","file_id") REFERENCES "public"."file"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file_seen" ADD CONSTRAINT "file_seen_project_id_file_id_file_project_id_id_fk" FOREIGN KEY ("project_id","file_id") REFERENCES "public"."file"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file_version" ADD CONSTRAINT "file_version_project_id_file_id_file_project_id_id_fk" FOREIGN KEY ("project_id","file_id") REFERENCES "public"."file"("project_id","id") ON DELETE cascade ON UPDATE cascade;