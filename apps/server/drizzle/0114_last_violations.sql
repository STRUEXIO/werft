ALTER TABLE "project_event" ADD COLUMN "online_url" text;--> statement-breakpoint
-- ADR 0231: Termine, deren Ort nur ein Link ist, bekommen ihn als Online-Teilnahme (Text-Orte bleiben)
UPDATE "project_event" SET "online_url" = btrim("location"), "location" = NULL WHERE "online_url" IS NULL AND btrim("location") ~* '^https?://[^[:space:]]+$';
