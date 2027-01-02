CREATE TABLE capacity_draft (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  user_id text NOT NULL,
  role text NOT NULL,
  week date NOT NULL,
  minutes integer NOT NULL,
  FOREIGN KEY (project_id, user_id) REFERENCES project_member(project_id, user_id) ON DELETE CASCADE,
  CONSTRAINT capacity_draft_slot CHECK (minutes BETWEEN 15 AND 10080 AND minutes % 15 = 0 AND extract(isodow FROM week) = 1)
);
--> statement-breakpoint
CREATE INDEX capacity_draft_user_idx ON capacity_draft(user_id, project_id);
