ALTER TABLE "task" ADD COLUMN "board_position" text COLLATE "C";--> statement-breakpoint
CREATE INDEX "task_board_pos_idx" ON "task" USING btree ("project_id","status_id","board_position");--> statement-breakpoint
-- 0.166 (W-R02): Altbestand einordnen – je Projekt und Status in der bisherigen Boardreihenfolge (Liste, Position, ID).
-- Schlüssel im Format von fractional-indexing: „a“ + 1 Ziffer (62), „b“ + 2 Ziffern (3 844), „c“ + 3 Ziffern (238 328).
CREATE OR REPLACE FUNCTION werft_tmp_board_key(n bigint) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  digits constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  len int; head text; out text := ''; v bigint;
BEGIN
  IF n < 62 THEN len := 1; head := 'a'; v := n;
  ELSIF n < 62 + 3844 THEN len := 2; head := 'b'; v := n - 62;
  ELSE len := 3; head := 'c'; v := n - 62 - 3844;
  END IF;
  FOR i IN 1..len LOOP
    out := substr(digits, (v % 62)::int + 1, 1) || out;
    v := v / 62;
  END LOOP;
  RETURN head || out;
END $$;--> statement-breakpoint
UPDATE "task" t SET "board_position" = werft_tmp_board_key(r.n - 1)
FROM (
  SELECT tk.id, row_number() OVER (PARTITION BY tk.project_id, tk.status_id ORDER BY l.position COLLATE "C", l.id, tk.position COLLATE "C", tk.id) AS n
  FROM "task" tk JOIN "task_list" l ON l.id = tk.list_id
  WHERE tk.parent_id IS NULL
) r
WHERE t.id = r.id AND r.n <= 62 + 3844 + 238328;--> statement-breakpoint
DROP FUNCTION werft_tmp_board_key(bigint);
