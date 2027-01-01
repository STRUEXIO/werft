CREATE TABLE file_search_text (
  version_id uuid PRIMARY KEY REFERENCES file_version(id) ON DELETE CASCADE,
  body text
);
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE INDEX file_search_body_idx ON file_search_text USING gin (body gin_trgm_ops);
  END IF;
END $$;
