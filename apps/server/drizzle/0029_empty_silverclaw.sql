CREATE TABLE "user_hint" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"state" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_hint_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "spawned_from" uuid;--> statement-breakpoint
ALTER TABLE "user_hint" ADD CONSTRAINT "user_hint_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;