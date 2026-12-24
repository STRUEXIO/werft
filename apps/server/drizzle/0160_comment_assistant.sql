ALTER TABLE "comment" ADD COLUMN "bot" text;--> statement-breakpoint
ALTER TABLE "comment" ADD COLUMN "sources" jsonb;--> statement-breakpoint
ALTER TABLE "comment" ADD COLUMN "asked_by" text;--> statement-breakpoint
ALTER TABLE "comment" ADD COLUMN "question_id" uuid;--> statement-breakpoint
ALTER TABLE "comment" ADD CONSTRAINT "comment_asked_by_user_id_fk" FOREIGN KEY ("asked_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;