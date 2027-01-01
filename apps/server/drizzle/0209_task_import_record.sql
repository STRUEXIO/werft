CREATE TABLE "task_import_record" (
	"task_id" uuid PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "task_import_record" ADD CONSTRAINT "task_import_record_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_import_record_lookup" ON "task_import_record" USING btree ("source","external_id");