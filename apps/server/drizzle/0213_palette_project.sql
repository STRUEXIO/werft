CREATE INDEX task_palette_project_idx ON task(project_id, (completed_at IS NOT NULL), updated_at DESC, id)
  WHERE archived_at IS NULL;
