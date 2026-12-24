CREATE TABLE "goal_measurement" (
	"id" uuid PRIMARY KEY NOT NULL,
	"goal_id" uuid NOT NULL,
	"value" double precision NOT NULL,
	"date" date NOT NULL,
	"note" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_goal" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"area_id" uuid,
	"title" text NOT NULL,
	"criterion" text,
	"unit" text,
	"baseline" double precision,
	"target" double precision,
	"due_date" date,
	"owner_id" text,
	"note" text,
	"state" text DEFAULT 'open' NOT NULL,
	"state_reason" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "project_goal_state" CHECK ("project_goal"."state" in ('open', 'achieved', 'missed', 'dropped'))
);
--> statement-breakpoint
CREATE TABLE "project_risk" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"area_id" uuid,
	"title" text NOT NULL,
	"cause" text,
	"event" text,
	"impact" text,
	"probability" integer NOT NULL,
	"severity" integer NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"owner_id" text,
	"next_review" date,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "project_risk_state" CHECK ("project_risk"."state" in ('open', 'watching', 'closed')),
	CONSTRAINT "project_risk_levels" CHECK ("project_risk"."probability" between 1 and 3 and "project_risk"."severity" between 1 and 3)
);
--> statement-breakpoint
CREATE TABLE "risk_review" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"risk_id" uuid NOT NULL,
	"probability" integer NOT NULL,
	"severity" integer NOT NULL,
	"state" text NOT NULL,
	"next_review" date,
	"note" text,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "goal_measurement" ADD CONSTRAINT "goal_measurement_goal_id_project_goal_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."project_goal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_measurement" ADD CONSTRAINT "goal_measurement_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_goal" ADD CONSTRAINT "project_goal_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_goal" ADD CONSTRAINT "project_goal_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_goal" ADD CONSTRAINT "project_goal_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_risk" ADD CONSTRAINT "project_risk_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_risk" ADD CONSTRAINT "project_risk_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_risk" ADD CONSTRAINT "project_risk_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_review" ADD CONSTRAINT "risk_review_risk_id_project_risk_id_fk" FOREIGN KEY ("risk_id") REFERENCES "public"."project_risk"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_review" ADD CONSTRAINT "risk_review_reviewed_by_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "goal_measurement_goal_idx" ON "goal_measurement" USING btree ("goal_id","date");--> statement-breakpoint
CREATE INDEX "project_goal_project_idx" ON "project_goal" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_risk_project_idx" ON "project_risk" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "risk_review_risk_idx" ON "risk_review" USING btree ("risk_id","reviewed_at");