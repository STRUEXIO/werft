CREATE TABLE "drive_account" (
	"id" uuid PRIMARY KEY NOT NULL,
	"service_id" uuid NOT NULL,
	"user_id" text,
	"label" text NOT NULL,
	"identity" text NOT NULL,
	"account" text NOT NULL,
	"method" text NOT NULL,
	"secret" text NOT NULL,
	"state" text DEFAULT 'ok' NOT NULL,
	"error" text,
	"roots" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"workspace_ids" jsonb,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "drive_oauth_flow" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"service_id" uuid NOT NULL,
	"secret" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "drive_service" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"config" jsonb NOT NULL,
	"secret" text,
	"workspace_ids" jsonb,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file_version" ADD COLUMN "remote" jsonb;--> statement-breakpoint
ALTER TABLE "drive_account" ADD CONSTRAINT "drive_account_service_id_drive_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."drive_service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_account" ADD CONSTRAINT "drive_account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_account" ADD CONSTRAINT "drive_account_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_oauth_flow" ADD CONSTRAINT "drive_oauth_flow_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_oauth_flow" ADD CONSTRAINT "drive_oauth_flow_service_id_drive_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."drive_service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_service" ADD CONSTRAINT "drive_service_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "drive_account_user_idx" ON "drive_account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "drive_account_service_idx" ON "drive_account" USING btree ("service_id");--> statement-breakpoint
CREATE UNIQUE INDEX "drive_account_identity_idx" ON "drive_account" USING btree ("service_id","identity","user_id") WHERE user_id is not null;