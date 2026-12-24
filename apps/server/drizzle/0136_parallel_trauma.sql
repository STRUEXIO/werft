CREATE INDEX "task_project_page_open_idx" ON "task" USING btree ("project_id","position","id") WHERE archived_at is null and parent_id is null and completed_at is null;--> statement-breakpoint
CREATE INDEX "task_project_page_done_idx" ON "task" USING btree ("project_id","position","id") WHERE archived_at is null and parent_id is null and completed_at is not null;--> statement-breakpoint
CREATE INDEX "task_project_list_count_idx" ON "task" USING btree ("project_id","list_id","completed_at") WHERE archived_at is null and parent_id is null;--> statement-breakpoint
-- F4 (ADR 0284): planner costs for SSD storage. With the default random_page_cost of 4 PostgreSQL scans whole tables
-- instead of using the trigram indexes of the search (100 000 tasks: 120 ms instead of 15 ms). Only when the value is
-- still the default – a deliberately chosen setting stays. Without the right to change it the migration still succeeds.
DO $$
BEGIN
  IF current_setting('random_page_cost') = '4' THEN
    EXECUTE format('ALTER DATABASE %I SET random_page_cost = 1.1', current_database());
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'random_page_cost unverändert (keine Berechtigung)';
END $$;
