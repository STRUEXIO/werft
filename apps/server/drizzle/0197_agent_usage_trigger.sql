ALTER TABLE "agent_usage" ADD COLUMN "automatic" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "agent_usage" AS u SET "automatic" = true
FROM "agent_run" AS r
WHERE r.id = u.id AND r.workspace_id = u.workspace_id AND r.project_id = u.project_id AND r.automatic;
