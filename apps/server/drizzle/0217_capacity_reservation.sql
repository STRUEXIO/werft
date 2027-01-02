ALTER TABLE capacity_draft
  DROP CONSTRAINT capacity_request_state,
  ADD COLUMN booked_user text,
  ADD COLUMN booked_days jsonb,
  ADD CONSTRAINT capacity_booking CHECK (
    (state = 'reserved') = (booked_user IS NOT NULL)
    AND (state = 'reserved') = (booked_days IS NOT NULL)
  ),
  ADD CONSTRAINT capacity_request_state CHECK (
    state IN ('private','pending','approved','reserved','declined','alternative','withdrawn')
    AND (state = 'private') = (team_id IS NULL)
    AND (alternative IS NULL OR extract(isodow FROM alternative) = 1)
  );
--> statement-breakpoint
CREATE INDEX capacity_booked_idx ON capacity_draft(booked_user) WHERE state = 'reserved';
