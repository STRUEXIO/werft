ALTER TABLE "intake_form" ADD COLUMN "submission_limit" integer;--> statement-breakpoint
ALTER TABLE "intake_form" ADD COLUMN "limit_text" text DEFAULT '' NOT NULL;