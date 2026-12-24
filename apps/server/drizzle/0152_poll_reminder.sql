ALTER TABLE "notification" ADD COLUMN "poll_id" uuid;--> statement-breakpoint
ALTER TABLE "poll" ADD COLUMN "reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_poll_id_poll_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."poll"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_poll_idx" ON "notification" USING btree ("poll_id") WHERE poll_id is not null;