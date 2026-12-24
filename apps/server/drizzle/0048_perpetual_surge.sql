CREATE TABLE "decision_record" (
	"id" uuid PRIMARY KEY NOT NULL,
	"request_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"option_id" text,
	"text" text NOT NULL,
	"rationale" text,
	"decided_by" text,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"supersedes_id" uuid
);
--> statement-breakpoint
CREATE TABLE "decision_request" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"area_id" uuid,
	"question" text NOT NULL,
	"context" text,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"responsible_id" text,
	"due_date" date,
	"state" text DEFAULT 'open' NOT NULL,
	"topic_id" uuid,
	"withdrawn_at" timestamp with time zone,
	"withdraw_reason" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "decision_id" uuid;--> statement-breakpoint
ALTER TABLE "decision_record" ADD CONSTRAINT "decision_record_request_id_decision_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."decision_request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_record" ADD CONSTRAINT "decision_record_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_request" ADD CONSTRAINT "decision_request_responsible_id_user_id_fk" FOREIGN KEY ("responsible_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_request" ADD CONSTRAINT "decision_request_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_request" ADD CONSTRAINT "decision_request_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "decision_record_request_idx" ON "decision_record" USING btree ("request_id","decided_at");--> statement-breakpoint
CREATE INDEX "decision_request_project_idx" ON "decision_request" USING btree ("project_id","state");--> statement-breakpoint
ALTER TABLE "decision_request" ADD CONSTRAINT "decision_request_state_check" CHECK ("state" in ('draft', 'open', 'decided', 'withdrawn'));--> statement-breakpoint
-- ADR 0077: festgehaltene Entscheidungen sind unveränderlich (nur anfügen; Löschen nur mit dem Projekt bzw. der Anfrage)
CREATE OR REPLACE FUNCTION decision_record_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- einzige Ausnahme: gelöschtes Konto (Fremdschlüssel ON DELETE SET NULL)
  IF NEW.decided_by IS NULL AND OLD.decided_by IS NOT NULL AND (NEW.id, NEW.request_id, NEW.project_id, NEW.option_id, NEW.text, NEW.rationale, NEW.decided_at, NEW.supersedes_id) IS NOT DISTINCT FROM (OLD.id, OLD.request_id, OLD.project_id, OLD.option_id, OLD.text, OLD.rationale, OLD.decided_at, OLD.supersedes_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'decision_record ist unveränderlich';
END;
$$;--> statement-breakpoint
CREATE TRIGGER decision_record_no_update BEFORE UPDATE ON "decision_record" FOR EACH ROW EXECUTE FUNCTION decision_record_immutable();
