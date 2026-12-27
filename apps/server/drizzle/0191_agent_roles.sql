ALTER TABLE "agent" ADD COLUMN "role" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent" ADD COLUMN "icon" text DEFAULT 'bot' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent" ADD COLUMN "lead_only" boolean DEFAULT false NOT NULL;