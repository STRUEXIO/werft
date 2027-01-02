-- Large TOAST values make a sequential scan expensive even with very few rows.
-- Keep the planner preference local to this lookup and preserve caller privileges.
CREATE FUNCTION werft_document_matches(text)
RETURNS TABLE(version_id uuid, format text)
LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT x.version_id, x.format FROM file_search_text x WHERE x.body ILIKE $1
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('file_search_body_idx') IS NOT NULL THEN
    ALTER FUNCTION werft_document_matches(text) SET enable_seqscan = off;
  END IF;
END $$;
