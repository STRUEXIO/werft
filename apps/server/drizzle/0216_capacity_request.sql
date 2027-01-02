ALTER TABLE capacity_draft
  ADD COLUMN team_id uuid REFERENCES team(id),
  ADD COLUMN state text NOT NULL DEFAULT 'private',
  ADD COLUMN alternative date,
  ADD COLUMN revision integer NOT NULL DEFAULT 0,
  ADD COLUMN decided_by text,
  ADD COLUMN changed_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT capacity_request_state CHECK (
    state IN ('private','pending','approved','declined','alternative','withdrawn')
    AND (state = 'private') = (team_id IS NULL)
    AND (alternative IS NULL OR extract(isodow FROM alternative) = 1)
  );
--> statement-breakpoint
CREATE INDEX capacity_request_team_idx ON capacity_draft(team_id, state);
