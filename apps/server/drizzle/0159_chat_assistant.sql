ALTER TABLE "messenger_message" ADD COLUMN "bot" text;--> statement-breakpoint
ALTER TABLE "messenger_message" ADD COLUMN "sources" jsonb;--> statement-breakpoint
ALTER TABLE "messenger_message" ADD COLUMN "asked_by" text;--> statement-breakpoint
ALTER TABLE "messenger_message" ADD CONSTRAINT "messenger_message_asked_by_user_id_fk" FOREIGN KEY ("asked_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;