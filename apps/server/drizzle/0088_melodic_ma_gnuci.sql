CREATE TABLE "personal_plan_account" (
	"user_id" text PRIMARY KEY NOT NULL,
	"prefs" jsonb NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "personal_plan_block" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"task_id" uuid,
	"title" text DEFAULT '' NOT NULL,
	"kind" text NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"zone" text NOT NULL,
	"state" text DEFAULT 'planned' NOT NULL,
	"reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "personal_plan_block_duration" CHECK ("personal_plan_block"."end_at">"personal_plan_block"."start_at" and "personal_plan_block"."end_at"<="personal_plan_block"."start_at"+interval '24 hours')
);
--> statement-breakpoint
CREATE TABLE "personal_calendar_connection" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"identity" text NOT NULL,
	"name" text NOT NULL,
	"account" text NOT NULL,
	"secret" text NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "personal_plan_mutation" (
	"user_id" text NOT NULL,
	"op_id" text NOT NULL,
	"hash" text NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_plan_mutation_user_id_op_id_pk" PRIMARY KEY("user_id","op_id")
);
--> statement-breakpoint
CREATE TABLE "personal_calendar_oauth" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"secret" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "personal_calendar_source" (
	"id" uuid PRIMARY KEY NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"color" text DEFAULT '#426aa8' NOT NULL,
	"zone" text DEFAULT 'Europe/Berlin' NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"display" text DEFAULT 'details' NOT NULL,
	"blocks_time" boolean DEFAULT true NOT NULL,
	"all_day_policy" text DEFAULT 'provider' NOT NULL,
	"use_buffer" boolean DEFAULT true NOT NULL,
	"health" text DEFAULT 'connecting' NOT NULL,
	"checked_at" timestamp with time zone,
	"error" text,
	"version" integer DEFAULT 1 NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"next_sync_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_until" timestamp with time zone,
	"lease_id" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"from_day" text,
	"to_day" text,
	"requested_from" text,
	"requested_to" text,
	"occurrences" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sync_state" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "personal_plan_account" ADD CONSTRAINT "personal_plan_account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_plan_block" ADD CONSTRAINT "personal_plan_block_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_calendar_connection" ADD CONSTRAINT "personal_calendar_connection_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_plan_mutation" ADD CONSTRAINT "personal_plan_mutation_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_calendar_oauth" ADD CONSTRAINT "personal_calendar_oauth_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_calendar_source" ADD CONSTRAINT "personal_calendar_source_connection_id_personal_calendar_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."personal_calendar_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "personal_plan_block_owner_time" ON "personal_plan_block" USING btree ("user_id","start_at");--> statement-breakpoint
CREATE UNIQUE INDEX "personal_calendar_connection_identity" ON "personal_calendar_connection" USING btree ("user_id","provider","identity");--> statement-breakpoint
CREATE UNIQUE INDEX "personal_calendar_source_identity" ON "personal_calendar_source" USING btree ("connection_id","external_id");--> statement-breakpoint
CREATE INDEX "personal_calendar_source_due" ON "personal_calendar_source" USING btree ("enabled","next_sync_at");
--> statement-breakpoint
-- Abschluss/Archivierung deaktiviert zukünftige persönliche Blöcke dauerhaft.
-- Ein Wiederöffnen der Aufgabe erzeugt keine stillen Zeitreservierungen.
CREATE FUNCTION personal_plan_task_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE person text;
BEGIN
  IF NEW.completed_at IS NOT NULL OR NEW.archived_at IS NOT NULL THEN
    FOR person IN
      UPDATE personal_plan_block SET state='inactive', reason='Aufgabe erledigt oder archiviert', version=version+1
      WHERE task_id=NEW.id AND state='planned' AND end_at>now()
      RETURNING user_id
    LOOP
      PERFORM pg_notify('werft_inbox',person);
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER personal_plan_task_changed AFTER UPDATE OF completed_at,archived_at ON "task"
FOR EACH ROW EXECUTE FUNCTION personal_plan_task_changed();
