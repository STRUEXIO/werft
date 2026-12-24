CREATE TABLE "task_counter" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saved_view" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"filters" jsonb NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "key" text;--> statement-breakpoint
-- P25: Derive a workspace-unique code from the first four characters of the name after transliterating umlauts. Start with a letter.
WITH base AS (
  SELECT id, workspace_id, created_at,
    coalesce(nullif(left(regexp_replace(upper(replace(replace(replace(replace(lower(name), 'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue'), 'ß', 'ss')), '[^A-Z0-9]', '', 'g'), 4), ''), 'PRJ') AS k
  FROM project
), fixed AS (
  SELECT id, workspace_id, created_at, CASE WHEN k ~ '^[A-Z]' THEN (CASE WHEN length(k) < 2 THEN k || 'RJ' ELSE k END) ELSE left('P' || k, 6) END AS k FROM base
), numbered AS (
  SELECT id, k, row_number() OVER (PARTITION BY workspace_id, k ORDER BY created_at, id) AS rn FROM fixed
)
UPDATE project p SET key = CASE WHEN n.rn = 1 THEN n.k ELSE left(n.k, 6 - length(n.rn::text)) || n.rn END FROM numbered n WHERE n.id = p.id;--> statement-breakpoint
ALTER TABLE "project" ALTER COLUMN "key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "number" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- P25: Number existing tasks in creation order and initialize each project's counter.
UPDATE task t SET number = s.n FROM (SELECT id, row_number() OVER (PARTITION BY project_id ORDER BY created_at, id) AS n FROM task) s WHERE s.id = t.id;--> statement-breakpoint
INSERT INTO task_counter (project_id, seq) SELECT p.id, coalesce((SELECT max(number) FROM task WHERE project_id = p.id), 0) FROM project p;--> statement-breakpoint
ALTER TABLE "task_counter" ADD CONSTRAINT "task_counter_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_view" ADD CONSTRAINT "saved_view_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_view" ADD CONSTRAINT "saved_view_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "saved_view_project_idx" ON "saved_view" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_ws_key_idx" ON "project" USING btree ("workspace_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "task_project_number_idx" ON "task" USING btree ("project_id","number");--> statement-breakpoint
-- P25: Assign a number on every creation path, including bulk creation, copies, recurrences and tasks from conversations.
CREATE FUNCTION werft_task_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO task_counter (project_id, seq) VALUES (NEW.project_id, 1)
  ON CONFLICT (project_id) DO UPDATE SET seq = task_counter.seq + 1
  RETURNING seq INTO NEW.number;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER task_number BEFORE INSERT ON task FOR EACH ROW EXECUTE FUNCTION werft_task_number();