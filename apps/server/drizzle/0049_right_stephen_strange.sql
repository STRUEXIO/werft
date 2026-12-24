ALTER TABLE "project_event" ADD COLUMN "series_id" uuid;--> statement-breakpoint
ALTER TABLE "project_event" ADD COLUMN "series_index" integer;--> statement-breakpoint
ALTER TABLE "project_event" ADD COLUMN "series_count" integer;--> statement-breakpoint
ALTER TABLE "project_event" ADD COLUMN "series_rule" jsonb;--> statement-breakpoint
CREATE INDEX "project_event_series_idx" ON "project_event" USING btree ("series_id","series_index");