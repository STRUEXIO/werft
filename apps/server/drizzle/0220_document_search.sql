ALTER TABLE file_search_text
  ADD COLUMN format text NOT NULL DEFAULT 'plain',
  ADD COLUMN checked_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN status text NOT NULL DEFAULT 'ready';
