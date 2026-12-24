ALTER TABLE "journal_entry" ADD COLUMN "ai_period" text;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_ai_period" ON "journal_entry" USING btree ("project_id","ai_period");