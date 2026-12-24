ALTER TABLE "talk_message" ADD COLUMN "bot" text;--> statement-breakpoint
ALTER TABLE "talk_message" ADD COLUMN "sources" jsonb;--> statement-breakpoint
ALTER TABLE "talk_message" ADD COLUMN "asked_by" text;--> statement-breakpoint
ALTER TABLE "talk_message" ADD COLUMN "question_id" uuid;--> statement-breakpoint
ALTER TABLE "talk_post" ADD COLUMN "bot" text;--> statement-breakpoint
ALTER TABLE "talk_post" ADD COLUMN "sources" jsonb;--> statement-breakpoint
ALTER TABLE "talk_post" ADD COLUMN "asked_by" text;--> statement-breakpoint
ALTER TABLE "talk_post" ADD COLUMN "question_id" uuid;--> statement-breakpoint
ALTER TABLE "talk_message" ADD CONSTRAINT "talk_message_asked_by_user_id_fk" FOREIGN KEY ("asked_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talk_post" ADD CONSTRAINT "talk_post_asked_by_user_id_fk" FOREIGN KEY ("asked_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;