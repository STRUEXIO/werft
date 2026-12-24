CREATE TABLE "user_display" (
	"user_id" text PRIMARY KEY NOT NULL,
	"theme" text NOT NULL,
	"density" text NOT NULL,
	"motion" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_display" ADD CONSTRAINT "user_display_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;