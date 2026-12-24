CREATE TABLE "project_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"area_id" uuid,
	"title" text NOT NULL,
	"all_day" boolean DEFAULT true NOT NULL,
	"start_day" date,
	"end_day" date,
	"start_at" timestamp with time zone,
	"end_at" timestamp with time zone,
	"time_zone" text NOT NULL,
	"location" text,
	"notes" text,
	"responsible_ids" text[] DEFAULT '{}' NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_event_project_idx" ON "project_event" USING btree ("project_id","start_day");--> statement-breakpoint
CREATE INDEX "project_event_at_idx" ON "project_event" USING btree ("project_id","start_at");--> statement-breakpoint
-- ADR 0072: The end must not precede the start. Use dates for all-day events and timestamps for timed events. Never mix them.
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_span_check" CHECK (
	("start_day" IS NULL AND "start_at" IS NULL AND "end_day" IS NULL AND "end_at" IS NULL)
	OR ("all_day" AND "start_day" IS NOT NULL AND "end_day" IS NOT NULL AND "end_day" >= "start_day" AND "start_at" IS NULL AND "end_at" IS NULL)
	OR (NOT "all_day" AND "start_at" IS NOT NULL AND "end_at" IS NOT NULL AND "end_at" > "start_at" AND "start_day" IS NOT NULL AND "end_day" IS NOT NULL)
);
