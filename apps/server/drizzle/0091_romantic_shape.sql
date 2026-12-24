ALTER TABLE "task_list" ADD COLUMN "own_workflow" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "task_status" ADD COLUMN "list_id" uuid;--> statement-breakpoint
ALTER TABLE "custom_field" ADD COLUMN "list_ids" jsonb;--> statement-breakpoint
ALTER TABLE "task_status" ADD CONSTRAINT "task_status_project_id_list_id_task_list_project_id_id_fk" FOREIGN KEY ("project_id","list_id") REFERENCES "public"."task_list"("project_id","id") ON DELETE cascade ON UPDATE cascade;
--> statement-breakpoint
WITH numbered AS (
 SELECT id, row_number() OVER (PARTITION BY project_id, list_id ORDER BY position COLLATE "C", id) AS n
 FROM task_status WHERE category = 'done'
)
UPDATE task_status SET category = 'active', version = version + 1 WHERE id IN (SELECT id FROM numbered WHERE n > 1);
--> statement-breakpoint
CREATE UNIQUE INDEX task_status_one_done_scope ON task_status (project_id, COALESCE(list_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE category = 'done';
