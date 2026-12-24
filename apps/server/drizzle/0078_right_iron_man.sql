CREATE TABLE "time_cost_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"report_number" integer NOT NULL,
	"expense_id" uuid,
	"user_id" text,
	"task_id" uuid,
	"task_title" text,
	"day" date NOT NULL,
	"minutes" integer NOT NULL,
	"rate_cents" integer,
	"cents" integer NOT NULL,
	"reason" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "budget_expense" ADD COLUMN "origin" text;--> statement-breakpoint
ALTER TABLE "time_cost" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "time_cost" ADD COLUMN "day" date;--> statement-breakpoint
ALTER TABLE "time_cost" ADD COLUMN "rate_cents" integer;--> statement-breakpoint
ALTER TABLE "time_cost" ADD COLUMN "report_number" integer;--> statement-breakpoint
ALTER TABLE "time_cost" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "time_cost_line" ADD CONSTRAINT "time_cost_line_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_cost_line" ADD CONSTRAINT "time_cost_line_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "time_cost_line_project_idx" ON "time_cost_line" USING btree ("project_id","entry_id");--> statement-breakpoint
CREATE INDEX "time_cost_line_task_idx" ON "time_cost_line" USING btree ("task_id");--> statement-breakpoint
-- Backfill the origin and cost-bearing version for records from 0.138–0.140 without changing amounts.
UPDATE "budget_expense" SET "origin" = 'time' WHERE "id" IN (SELECT "expense_id" FROM "time_cost") OR "title" LIKE 'Arbeitszeit (Nachweis Nr. %' OR "title" LIKE 'Korrektur Arbeitszeit (Nachweis Nr. %';--> statement-breakpoint
UPDATE "time_cost" c SET "user_id" = e."user_id", "day" = e."day", "task_id" = e."task_id" FROM "time_entry" e WHERE e."id" = c."entry_id";--> statement-breakpoint
UPDATE "time_cost" c SET "report_number" = r."number" FROM "time_report" r WHERE r."id" = c."report_id";--> statement-breakpoint
UPDATE "time_cost" SET "rate_cents" = CASE WHEN "minutes" > 0 THEN round("cents" * 60.0 / "minutes")::int END;--> statement-breakpoint
INSERT INTO "time_cost_line" ("id", "project_id", "entry_id", "report_id", "report_number", "expense_id", "user_id", "task_id", "day", "minutes", "rate_cents", "cents", "reason")
  SELECT gen_random_uuid(), "project_id", "entry_id", "report_id", coalesce("report_number", 0), "expense_id", "user_id", "task_id", coalesce("day", current_date), "minutes", "rate_cents", "cents", 'new' FROM "time_cost";
