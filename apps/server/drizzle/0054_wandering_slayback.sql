CREATE TABLE "time_entry" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"task_id" uuid,
	"day" date NOT NULL,
	"minutes" integer NOT NULL,
	"activity" text,
	"note" text,
	"state" text DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "time_entry_minutes" CHECK ("time_entry"."minutes" between 1 and 1440),
	CONSTRAINT "time_entry_state" CHECK ("time_entry"."state" in ('draft', 'submitted'))
);
--> statement-breakpoint
CREATE TABLE "time_entry_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"before" jsonb NOT NULL,
	"after" jsonb,
	"reason" text,
	"changed_by" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "time_report" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"user_id" text,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"snapshot" jsonb NOT NULL,
	"note" text,
	"supersedes_id" uuid,
	"released_by" text,
	"released_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "time_timer" (
	"project_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"task_id" uuid,
	"activity" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "time_timer_project_id_user_id_pk" PRIMARY KEY("project_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "time_entry" ADD CONSTRAINT "time_entry_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entry" ADD CONSTRAINT "time_entry_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entry" ADD CONSTRAINT "time_entry_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entry_change" ADD CONSTRAINT "time_entry_change_changed_by_user_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_report" ADD CONSTRAINT "time_report_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_report" ADD CONSTRAINT "time_report_released_by_user_id_fk" FOREIGN KEY ("released_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_report" ADD CONSTRAINT "time_report_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_timer" ADD CONSTRAINT "time_timer_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_timer" ADD CONSTRAINT "time_timer_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_timer" ADD CONSTRAINT "time_timer_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "time_entry_project_idx" ON "time_entry" USING btree ("project_id","day");--> statement-breakpoint
CREATE INDEX "time_entry_user_idx" ON "time_entry" USING btree ("user_id","day");--> statement-breakpoint
CREATE INDEX "time_entry_change_entry_idx" ON "time_entry_change" USING btree ("entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "time_report_number_idx" ON "time_report" USING btree ("project_id","number");--> statement-breakpoint
-- ADR 0085: freigegebene Nachweise sind eingefroren (Korrekturen ändern die Auswertung, nie die Fassung)
CREATE OR REPLACE FUNCTION time_report_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Ausnahme: gelöschte Konten (Fremdschlüssel ON DELETE SET NULL)
  IF (NEW.id, NEW.project_id, NEW.number, NEW.from_day, NEW.to_day, NEW.snapshot, NEW.note, NEW.supersedes_id, NEW.released_at) IS NOT DISTINCT FROM (OLD.id, OLD.project_id, OLD.number, OLD.from_day, OLD.to_day, OLD.snapshot, OLD.note, OLD.supersedes_id, OLD.released_at)
     AND (NEW.user_id IS NOT DISTINCT FROM OLD.user_id OR NEW.user_id IS NULL)
     AND (NEW.released_by IS NOT DISTINCT FROM OLD.released_by OR NEW.released_by IS NULL) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'time_report ist unveränderlich';
END;
$$;--> statement-breakpoint
CREATE TRIGGER time_report_no_update BEFORE UPDATE ON "time_report" FOR EACH ROW EXECUTE FUNCTION time_report_immutable();
