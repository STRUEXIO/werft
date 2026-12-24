CREATE TABLE "project_grant" (
	"project_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"area_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_grant_project_id_user_id_area_id_pk" PRIMARY KEY("project_id","user_id","area_id")
);
--> statement-breakpoint
ALTER TABLE "invitation" ADD COLUMN "guest" jsonb;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "guest_access" text;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "guest_whole" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_grant" ADD CONSTRAINT "project_grant_area_id_area_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."area"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_grant" ADD CONSTRAINT "project_grant_project_id_user_id_project_member_project_id_user_id_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."project_member"("project_id","user_id") ON DELETE cascade ON UPDATE no action;