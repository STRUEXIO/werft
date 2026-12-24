-- ADR 0277: trigram indexes for the search (ilike '%…%' keeps its meaning, the index only speeds it up).
-- pg_trgm is a trusted extension (PostgreSQL 13+): the database owner may create it. Without the right to do so the
-- migration still succeeds and the search works as before, only without these indexes.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN insufficient_privilege OR feature_not_supported OR undefined_file THEN
  RAISE NOTICE 'pg_trgm nicht verfügbar – Suche ohne Trigramm-Indizes';
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE INDEX IF NOT EXISTS task_title_trgm_idx ON task USING gin (title gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS task_description_trgm_idx ON task USING gin (description gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS doc_page_title_trgm_idx ON doc_page USING gin (title gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS doc_content_text_trgm_idx ON doc_content USING gin (text gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS comment_body_trgm_idx ON comment USING gin (body gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS talk_topic_title_trgm_idx ON talk_topic USING gin (title gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS talk_topic_body_trgm_idx ON talk_topic USING gin (body gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS journal_entry_title_trgm_idx ON journal_entry USING gin (title gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS journal_entry_body_trgm_idx ON journal_entry USING gin (body gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS file_name_trgm_idx ON file USING gin (name gin_trgm_ops);
  END IF;
END $$;
