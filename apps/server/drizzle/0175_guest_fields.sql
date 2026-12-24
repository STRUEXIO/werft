ALTER TABLE "event_registration" ADD COLUMN "extra" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "event_seating" ADD COLUMN "choice_label" text DEFAULT 'Menü' NOT NULL;--> statement-breakpoint
ALTER TABLE "event_seating" ADD COLUMN "fields" jsonb DEFAULT '[]'::jsonb NOT NULL;