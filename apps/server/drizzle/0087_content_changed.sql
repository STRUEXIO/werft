ALTER TABLE "task" ADD COLUMN "content_changed_at" timestamp with time zone;--> statement-breakpoint
-- W-R04: Initialize from the previous measure of all edits. Only content changes count from now on.
UPDATE "task" SET "content_changed_at" = "updated_at";
