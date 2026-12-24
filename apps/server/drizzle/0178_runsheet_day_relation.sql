ALTER TABLE "run_sheet" ADD COLUMN "day_from" text;--> statement-breakpoint
ALTER TABLE "run_sheet" ADD COLUMN "day_offset" integer DEFAULT 0 NOT NULL;