ALTER TABLE "share_link" ADD COLUMN "journal_scope" jsonb;--> statement-breakpoint
ALTER TABLE "share_link" ADD COLUMN "label" text;--> statement-breakpoint
ALTER TABLE "journal_entry" ADD COLUMN "internal" boolean DEFAULT false NOT NULL;