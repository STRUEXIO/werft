ALTER TABLE "intake_form" ADD COLUMN "waitlist" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "intake_item" ADD COLUMN "waitlisted" boolean DEFAULT false NOT NULL;