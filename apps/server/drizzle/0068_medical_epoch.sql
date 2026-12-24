CREATE TABLE "task_moved" (
	"from_project_id" uuid NOT NULL,
	"from_number" integer NOT NULL,
	"task_id" uuid NOT NULL,
	"moved_by" text,
	"moved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_moved_from_project_id_from_number_pk" PRIMARY KEY("from_project_id","from_number")
);
--> statement-breakpoint
ALTER TABLE "task_assignee" DROP CONSTRAINT "task_assignee_project_id_task_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "task_dependency" DROP CONSTRAINT "task_dependency_project_id_task_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "task_dependency" DROP CONSTRAINT "task_dependency_project_id_depends_on_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "task_grant" DROP CONSTRAINT "task_grant_project_id_task_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "comment" DROP CONSTRAINT "comment_project_id_task_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "attachment" DROP CONSTRAINT "attachment_project_id_task_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "reminder" DROP CONSTRAINT "reminder_project_id_task_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "task_follower" DROP CONSTRAINT "task_follower_project_id_task_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "my_day" DROP CONSTRAINT "my_day_project_id_task_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "task_label" DROP CONSTRAINT "task_label_project_id_task_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "checklist_item" DROP CONSTRAINT "checklist_item_project_id_task_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "file_link" DROP CONSTRAINT "file_link_project_id_task_id_task_project_id_id_fk";
--> statement-breakpoint
ALTER TABLE "task_moved" ADD CONSTRAINT "task_moved_moved_by_user_id_fk" FOREIGN KEY ("moved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_moved_task_idx" ON "task_moved" USING btree ("task_id");--> statement-breakpoint
ALTER TABLE "task_assignee" ADD CONSTRAINT "task_assignee_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "task_dependency" ADD CONSTRAINT "task_dependency_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "task_dependency" ADD CONSTRAINT "task_dependency_project_id_depends_on_id_task_project_id_id_fk" FOREIGN KEY ("project_id","depends_on_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "task_grant" ADD CONSTRAINT "task_grant_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "comment" ADD CONSTRAINT "comment_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "attachment" ADD CONSTRAINT "attachment_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "reminder" ADD CONSTRAINT "reminder_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "task_follower" ADD CONSTRAINT "task_follower_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "my_day" ADD CONSTRAINT "my_day_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "task_label" ADD CONSTRAINT "task_label_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "checklist_item" ADD CONSTRAINT "checklist_item_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file_link" ADD CONSTRAINT "file_link_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
-- ADR 0123: Aufgabe wechselt das Projekt → neue Nummer im Zielprojekt (Trigger bleibt einzige Quelle der Nummern)
CREATE OR REPLACE FUNCTION werft_task_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.project_id = OLD.project_id THEN
    RETURN NEW;
  END IF;
  INSERT INTO task_counter (project_id, seq) VALUES (NEW.project_id, 1)
  ON CONFLICT (project_id) DO UPDATE SET seq = task_counter.seq + 1
  RETURNING seq INTO NEW.number;
  RETURN NEW;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS task_number ON task;--> statement-breakpoint
CREATE TRIGGER task_number BEFORE INSERT OR UPDATE OF project_id ON task FOR EACH ROW EXECUTE FUNCTION werft_task_number();
