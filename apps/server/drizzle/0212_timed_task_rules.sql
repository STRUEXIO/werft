ALTER TABLE automation_run ADD COLUMN scheduled_at timestamptz,
  ADD COLUMN schedule_zone text, ADD COLUMN finished_at timestamptz;
--> statement-breakpoint
CREATE INDEX task_timed_due_idx ON task(project_id, due_date)
  WHERE due_time IS NOT NULL AND archived_at IS NULL;
