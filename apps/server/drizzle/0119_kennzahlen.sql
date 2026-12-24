ALTER TABLE "user_display" ADD COLUMN "insights" text DEFAULT 'on' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_display" ADD COLUMN "insights_hidden" jsonb DEFAULT '[]'::jsonb NOT NULL;