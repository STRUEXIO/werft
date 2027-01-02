ALTER TABLE capacity_draft
  DROP CONSTRAINT capacity_request_state,
  ADD COLUMN allow_tasks boolean NOT NULL DEFAULT false,
  ADD COLUMN converted integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT capacity_conversion CHECK (
    converted BETWEEN 0 AND minutes AND (converted = minutes) = (state = 'allocated')
    AND (NOT allow_tasks OR state = 'reserved')
  ),
  ADD CONSTRAINT capacity_request_state CHECK (
    state IN ('private','pending','approved','reserved','allocated','declined','alternative','withdrawn')
    AND (state = 'private') = (team_id IS NULL)
    AND (alternative IS NULL OR extract(isodow FROM alternative) = 1)
  );
