ALTER TABLE "project_event" ADD COLUMN "online_url" text;--> statement-breakpoint
-- ADR 0231: Treat a URL-only location as the online meeting link. Leave text locations intact.
UPDATE "project_event" SET "online_url" = btrim("location"), "location" = NULL WHERE "online_url" IS NULL AND btrim("location") ~* '^https?://[^[:space:]]+$';
