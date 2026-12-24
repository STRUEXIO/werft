CREATE TABLE "form_challenge_used" (
	"challenge" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "intake_form" ADD COLUMN "challenge" boolean DEFAULT false NOT NULL;