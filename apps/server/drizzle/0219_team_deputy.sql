ALTER TABLE team
  ADD COLUMN deputy jsonb,
  ADD CONSTRAINT team_deputy_member CHECK (deputy IS NULL OR (
    NOT archived AND lead_id IS NOT NULL AND deputy ?& ARRAY['userId','from','until']
    AND lead_id <> (deputy->>'userId') AND member_ids ? (deputy->>'userId')
    AND (deputy->>'from')::timestamptz < (deputy->>'until')::timestamptz
  ));
--> statement-breakpoint
CREATE INDEX capacity_pending_age_idx ON capacity_draft (changed_at, team_id) WHERE state = 'pending';
