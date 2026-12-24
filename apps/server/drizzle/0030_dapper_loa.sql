CREATE TABLE "user_recent" (
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"context" text,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_recent_user_id_kind_target_id_pk" PRIMARY KEY("user_id","kind","target_id")
);
--> statement-breakpoint
ALTER TABLE "user_recent" ADD CONSTRAINT "user_recent_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_recent" ADD CONSTRAINT "user_recent_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_recent_user_idx" ON "user_recent" USING btree ("user_id","used_at");