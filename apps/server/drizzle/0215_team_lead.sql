ALTER TABLE team ADD COLUMN lead_id text;
--> statement-breakpoint
ALTER TABLE team ADD CONSTRAINT team_lead_member CHECK (lead_id IS NULL OR (NOT archived AND member_ids ? lead_id));
