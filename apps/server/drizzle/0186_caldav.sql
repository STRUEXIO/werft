CREATE TABLE "caldav_access" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"secret_hash" text NOT NULL,
	"scope" text NOT NULL,
	"settings" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "caldav_item" (
	"access_id" uuid NOT NULL,
	"collection" text NOT NULL,
	"name" text NOT NULL,
	"uid" text NOT NULL,
	"task_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "caldav_item_access_id_collection_name_pk" PRIMARY KEY("access_id","collection","name")
);
--> statement-breakpoint
CREATE TABLE "caldav_project" (
	"access_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "caldav_project_access_id_project_id_pk" PRIMARY KEY("access_id","project_id")
);
--> statement-breakpoint
CREATE TABLE "caldav_sync" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"access_id" uuid NOT NULL,
	"collection" text NOT NULL,
	"state" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "caldav_access" ADD CONSTRAINT "caldav_access_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "caldav_access" ADD CONSTRAINT "caldav_access_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "caldav_item" ADD CONSTRAINT "caldav_item_access_id_caldav_access_id_fk" FOREIGN KEY ("access_id") REFERENCES "public"."caldav_access"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "caldav_item" ADD CONSTRAINT "caldav_item_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "caldav_project" ADD CONSTRAINT "caldav_project_access_id_caldav_access_id_fk" FOREIGN KEY ("access_id") REFERENCES "public"."caldav_access"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "caldav_project" ADD CONSTRAINT "caldav_project_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "caldav_sync" ADD CONSTRAINT "caldav_sync_access_id_caldav_access_id_fk" FOREIGN KEY ("access_id") REFERENCES "public"."caldav_access"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "caldav_access_secret_idx" ON "caldav_access" USING btree ("secret_hash");--> statement-breakpoint
CREATE INDEX "caldav_access_user_idx" ON "caldav_access" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "caldav_item_task_idx" ON "caldav_item" USING btree ("access_id","task_id");--> statement-breakpoint
CREATE INDEX "caldav_project_project_idx" ON "caldav_project" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "caldav_sync_access_idx" ON "caldav_sync" USING btree ("access_id","collection","created_at");