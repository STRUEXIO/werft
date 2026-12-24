ALTER TABLE "task" ADD COLUMN "content_changed_at" timestamp with time zone;--> statement-breakpoint
-- W-R04: Bestand – vorsichtig mit dem bisherigen Maß (jede Bearbeitung) beginnen; ab jetzt zählen nur Inhalte
UPDATE "task" SET "content_changed_at" = "updated_at";
