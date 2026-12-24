ALTER TABLE "doc_page" ADD COLUMN "note_date" date;--> statement-breakpoint
ALTER TABLE "doc_page" ADD COLUMN "tags" text[] DEFAULT '{}' NOT NULL;