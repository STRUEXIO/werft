ALTER TABLE "event" ADD COLUMN "area_id" uuid;--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "scoped" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Zugriffsbereich (P15): Bereich wird an allen Ebenen mitgeführt (Aufgaben = Bereich ihrer Liste, Unterordner und
-- Unterseiten = Bereich ihrer obersten Ebene), damit Abfragen und Ereignisse ohne Baumsuche filtern können.
UPDATE "task" t SET "area_id" = l."area_id" FROM "task_list" l WHERE l."id" = t."list_id" AND t."area_id" IS DISTINCT FROM l."area_id";--> statement-breakpoint
WITH RECURSIVE tree AS (
  SELECT "id", "area_id" AS root_area FROM "folder" WHERE "parent_id" IS NULL
  UNION ALL
  SELECT f."id", tree.root_area FROM "folder" f JOIN tree ON f."parent_id" = tree."id"
)
UPDATE "folder" f SET "area_id" = tree.root_area FROM tree WHERE tree."id" = f."id" AND f."area_id" IS DISTINCT FROM tree.root_area;--> statement-breakpoint
WITH RECURSIVE tree AS (
  SELECT "id", "area_id" AS root_area FROM "doc_page" WHERE "parent_id" IS NULL
  UNION ALL
  SELECT p."id", tree.root_area FROM "doc_page" p JOIN tree ON p."parent_id" = tree."id"
)
UPDATE "doc_page" p SET "area_id" = tree.root_area FROM tree WHERE tree."id" = p."id" AND p."area_id" IS DISTINCT FROM tree.root_area;
--> statement-breakpoint
-- Bereich immer mitführen (Trigger): Aufgaben übernehmen den Bereich ihrer Liste, Unterordner und Unterseiten den
-- ihrer übergeordneten Ebene. So kann keine Schreibstelle ihn vergessen.
CREATE OR REPLACE FUNCTION werft_task_area() RETURNS trigger AS $$
BEGIN
  NEW.area_id := (SELECT l.area_id FROM task_list l WHERE l.id = NEW.list_id);
  RETURN NEW;
END $$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER task_area BEFORE INSERT OR UPDATE OF list_id, area_id ON task FOR EACH ROW EXECUTE FUNCTION werft_task_area();--> statement-breakpoint
CREATE OR REPLACE FUNCTION werft_list_area() RETURNS trigger AS $$
BEGIN
  IF NEW.area_id IS DISTINCT FROM OLD.area_id THEN
    UPDATE task SET area_id = NEW.area_id WHERE list_id = NEW.id;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER task_list_area AFTER UPDATE OF area_id ON task_list FOR EACH ROW EXECUTE FUNCTION werft_list_area();--> statement-breakpoint
CREATE OR REPLACE FUNCTION werft_tree_area() RETURNS trigger AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    EXECUTE format('SELECT area_id FROM %I WHERE id = $1', TG_TABLE_NAME) INTO NEW.area_id USING NEW.parent_id;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE OR REPLACE FUNCTION werft_tree_area_down() RETURNS trigger AS $$
BEGIN
  IF NEW.area_id IS DISTINCT FROM OLD.area_id THEN
    EXECUTE format('UPDATE %I SET area_id = $1 WHERE parent_id = $2', TG_TABLE_NAME) USING NEW.area_id, NEW.id;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER folder_area BEFORE INSERT OR UPDATE OF parent_id, area_id ON folder FOR EACH ROW EXECUTE FUNCTION werft_tree_area();--> statement-breakpoint
CREATE TRIGGER folder_area_down AFTER UPDATE OF area_id ON folder FOR EACH ROW EXECUTE FUNCTION werft_tree_area_down();--> statement-breakpoint
CREATE TRIGGER doc_page_area BEFORE INSERT OR UPDATE OF parent_id, area_id ON doc_page FOR EACH ROW EXECUTE FUNCTION werft_tree_area();--> statement-breakpoint
CREATE TRIGGER doc_page_area_down AFTER UPDATE OF area_id ON doc_page FOR EACH ROW EXECUTE FUNCTION werft_tree_area_down();
--> statement-breakpoint
-- Bisherige Ereignisse: Inhaltsereignisse dem Bereich ihres Inhalts zuordnen (Verlauf filtert danach)
UPDATE "event" SET "scoped" = true WHERE "scope_type" = 'project' AND "type" ~ '^(list|section|task|comment|attachment|checklist|file|folder|page|talk|area\.changed)';--> statement-breakpoint
UPDATE "event" e SET "area_id" = t."area_id" FROM "task" t WHERE e."scoped" AND e."meta"->>'taskId' = t."id"::text;--> statement-breakpoint
UPDATE "event" e SET "area_id" = t."area_id" FROM "task" t WHERE e."scoped" AND e."type" LIKE 'task.%' AND e."entity_id" = t."id"::text;--> statement-breakpoint
UPDATE "event" e SET "area_id" = l."area_id" FROM "task_list" l WHERE e."scoped" AND e."type" LIKE 'list.%' AND e."entity_id" = l."id"::text;--> statement-breakpoint
UPDATE "event" e SET "area_id" = l."area_id" FROM "section" s JOIN "task_list" l ON l."id" = s."list_id" WHERE e."scoped" AND e."type" LIKE 'section.%' AND e."entity_id" = s."id"::text;--> statement-breakpoint
UPDATE "event" e SET "area_id" = f."area_id" FROM "file" x JOIN "folder" f ON f."id" = x."folder_id" WHERE e."scoped" AND e."type" LIKE 'file.%' AND e."entity_id" = x."id"::text;--> statement-breakpoint
UPDATE "event" e SET "area_id" = f."area_id" FROM "folder" f WHERE e."scoped" AND e."type" LIKE 'folder.%' AND e."entity_id" = f."id"::text;--> statement-breakpoint
UPDATE "event" e SET "area_id" = p."area_id" FROM "doc_page" p WHERE e."scoped" AND e."type" IN ('page.changed', 'page.removed') AND e."entity_id" = p."id"::text;--> statement-breakpoint
UPDATE "event" e SET "area_id" = p."area_id" FROM "doc_comment" c JOIN "doc_page" p ON p."id" = c."page_id" WHERE e."scoped" AND e."type" LIKE 'page.comment.%' AND e."entity_id" = c."id"::text;--> statement-breakpoint
UPDATE "event" e SET "area_id" = t."area_id" FROM "talk_topic" t WHERE e."scoped" AND e."type" LIKE 'talk.topic.%' AND e."entity_id" = t."id"::text;--> statement-breakpoint
UPDATE "event" e SET "area_id" = t."area_id" FROM "talk_post" p JOIN "talk_topic" t ON t."id" = p."topic_id" WHERE e."scoped" AND e."type" LIKE 'talk.post.%' AND e."entity_id" = p."id"::text;--> statement-breakpoint
UPDATE "event" e SET "area_id" = a."id" FROM "area" a WHERE e."scoped" AND e."type" = 'area.changed' AND e."entity_id" = a."id"::text;
