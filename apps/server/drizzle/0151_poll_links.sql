CREATE TABLE "poll_link_vote" (
	"id" uuid PRIMARY KEY NOT NULL,
	"poll_id" uuid NOT NULL,
	"name" text NOT NULL,
	"secret_hash" text NOT NULL,
	"answers" jsonb NOT NULL,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "poll" ADD COLUMN "link_token" text;--> statement-breakpoint
ALTER TABLE "poll_link_vote" ADD CONSTRAINT "poll_link_vote_poll_id_poll_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."poll"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "poll_link_vote_poll_idx" ON "poll_link_vote" USING btree ("poll_id");--> statement-breakpoint
CREATE UNIQUE INDEX "poll_link_token_idx" ON "poll" USING btree ("link_token");