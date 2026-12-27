ALTER TABLE "agent_run" ADD COLUMN "private_body" text;--> statement-breakpoint
-- Preserve revision identifiers, but only recover intact draft pairs.
CREATE TEMP TABLE legacy_agent_drafts ON COMMIT DROP AS
SELECT id, task_id, comment_id, attachment_id FROM agent_run
WHERE state <> 'accepted' AND (comment_id IS NOT NULL OR attachment_id IS NOT NULL);
--> statement-breakpoint
UPDATE agent_run r SET private_body = c.body
FROM "comment" c, attachment a
WHERE r.state IN ('review','rejected') AND c.id = r.comment_id AND c.task_id = r.task_id
  AND c.bot = 'assistant' AND c.version = 1 AND c.deleted_at IS NULL
  AND a.id = r.attachment_id AND a.task_id = r.task_id AND a.deleted_at IS NULL
  AND a.sha256 = r.digest AND encode(sha256(convert_to(c.body,'UTF8')), 'hex') = r.digest;
--> statement-breakpoint
-- Keep stream sequence numbers continuous without replaying private content or stale counts.
UPDATE "event" e SET type = 'task.agents', entity_id = d.task_id::text, payload = NULL, meta = NULL
FROM legacy_agent_drafts d WHERE e.task_id = d.task_id AND
e.entity_id IN (d.comment_id::text, d.attachment_id::text);
--> statement-breakpoint
-- Invalidate clients that already received a pre-upgrade draft.
INSERT INTO "event" (scope_type, scope_id, workspace_id, type, entity_id, task_id, scoped, area_id, payload)
SELECT 'project', t.project_id, t.workspace_id, item.kind, item.id::text, t.id, true, t.area_id,
       jsonb_build_object('id', item.id, 'taskId', t.id)
FROM legacy_agent_drafts d JOIN task t ON t.id = d.task_id
CROSS JOIN LATERAL (VALUES ('comment.removed', d.comment_id), ('attachment.removed', d.attachment_id)) item(kind, id)
WHERE item.id IS NOT NULL;
--> statement-breakpoint
DELETE FROM "comment" c USING legacy_agent_drafts d
WHERE c.id = d.comment_id AND c.task_id = d.task_id AND c.bot = 'assistant';
--> statement-breakpoint
-- The storage worker runs only after commit, including for remote storage.
INSERT INTO job(kind, payload)
SELECT 'attachment.cleanupDraft', jsonb_build_object('key', a.storage_key)
FROM attachment a JOIN legacy_agent_drafts d ON a.id = d.attachment_id AND a.task_id = d.task_id
WHERE a.storage_key = a.workspace_id::text || '/' || a.id::text;
--> statement-breakpoint
DELETE FROM attachment a USING legacy_agent_drafts d
WHERE a.id = d.attachment_id AND a.task_id = d.task_id;
--> statement-breakpoint
UPDATE agent_run r SET attachment_id = NULL FROM legacy_agent_drafts d WHERE r.id = d.id;
--> statement-breakpoint
-- Preserve unrelated task updates when replaying the project stream.
WITH counts AS (
  SELECT task_id,
    (SELECT count(*) FROM "comment" c WHERE c.task_id = d.task_id AND c.deleted_at IS NULL) AS comments,
    (SELECT count(*) FROM attachment a WHERE a.task_id = d.task_id AND a.deleted_at IS NULL) AS files
  FROM (SELECT DISTINCT task_id FROM legacy_agent_drafts) d
)
UPDATE "event" e SET payload = e.payload || jsonb_build_object('commentCount', c.comments, 'attachmentCount', c.files)
FROM counts c WHERE e.task_id = c.task_id AND e.type = 'task.changed' AND e.payload ? 'commentCount';
