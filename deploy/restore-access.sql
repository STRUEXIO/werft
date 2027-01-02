-- Run with psql -X -1 -v ON_ERROR_STOP=1. The application must stay stopped.
-- Temporary rows hold the independently confirmed access ceiling across the restore.
CREATE TEMP TABLE current_users ON COMMIT DROP AS
 SELECT id,email,is_instance_admin,admin_scopes,coalesce((to_jsonb(u)->>'login_blocked')::boolean,false) blocked FROM "user" u;
CREATE UNIQUE INDEX ON current_users(id);
SELECT email AS operator_email FROM current_users WHERE id=:'operator' AND is_instance_admin AND NOT blocked \gset
CREATE TEMP TABLE current_workspace ON COMMIT DROP AS
 SELECT workspace_id,user_id,role FROM workspace_member WHERE NOT suspended;
CREATE UNIQUE INDEX ON current_workspace(workspace_id,user_id);
CREATE TEMP TABLE current_members ON COMMIT DROP AS
 SELECT project_id,user_id,to_jsonb(m) - 'version' AS rights FROM project_member m;
CREATE UNIQUE INDEX ON current_members(project_id,user_id);
CREATE TEMP TABLE current_teams ON COMMIT DROP AS
 SELECT id,member_ids,project_ids FROM team WHERE NOT archived;
CREATE UNIQUE INDEX ON current_teams(id);
CREATE TEMP TABLE current_links ON COMMIT DROP AS
 SELECT 'share' AS kind,id,to_jsonb(l) - 'access_count' - 'last_access_at' AS rights FROM share_link l WHERE revoked_at IS NULL
 UNION ALL SELECT 'project',id,to_jsonb(l) - 'last_used_at' FROM project_link l WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX ON current_links(kind,id);
CREATE TEMP TABLE current_areas ON COMMIT DROP AS SELECT * FROM area_member;
CREATE TEMP TABLE current_grants ON COMMIT DROP AS SELECT * FROM project_grant;
CREATE TEMP TABLE current_tasks ON COMMIT DROP AS SELECT * FROM task_grant;
CREATE TEMP TABLE current_projects ON COMMIT DROP AS SELECT id FROM project WHERE trashed_at IS NULL;
-- The file is generated locally by pg_restore, never supplied by a browser.
\i :restore_file

SET LOCAL search_path = public, pg_temp;
-- Fail closed if access metadata cannot be reconciled.
DELETE FROM "session";
DELETE FROM verification;
DELETE FROM calendar_feed;
UPDATE api_token SET revoked_at=now() WHERE revoked_at IS NULL;
UPDATE caldav_access SET revoked_at=now() WHERE revoked_at IS NULL;
UPDATE scim_token SET revoked_at=now() WHERE revoked_at IS NULL;
UPDATE invitation SET revoked_at=now() WHERE revoked_at IS NULL AND accepted_at IS NULL;

UPDATE "user" u SET login_blocked=true,is_instance_admin=false,admin_scopes='[]'
 WHERE NOT EXISTS (SELECT FROM current_users c WHERE c.id=u.id AND c.email=u.email AND NOT c.blocked
 AND (NOT u.is_instance_admin OR c.is_instance_admin) AND u.admin_scopes <@ c.admin_scopes);
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM "user" WHERE is_instance_admin AND NOT login_blocked) THEN
   RAISE EXCEPTION 'No confirmed administrator. Restore cancelled.';
 END IF;
END $$;
UPDATE workspace_member m SET suspended=true,version=version+1 WHERE NOT suspended AND NOT EXISTS
 (SELECT FROM current_workspace c WHERE c.workspace_id=m.workspace_id AND c.user_id=m.user_id AND c.role=m.role);
WITH removed AS (
 DELETE FROM project_member m WHERE NOT EXISTS
 (SELECT FROM current_members c JOIN current_projects p ON p.id=c.project_id WHERE c.project_id=m.project_id
 AND c.user_id=m.user_id AND c.rights=to_jsonb(m)-'version')
 RETURNING workspace_id,project_id,user_id
)
INSERT INTO audit_log(action,actor_id,actor_email,via,workspace_id,project_id,target)
 SELECT 'restore.member.removed',:'operator',:'operator_email','restore',workspace_id,project_id,user_id FROM removed;

WITH changed AS (
 UPDATE team t SET
 member_ids=coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements_text(t.member_ids) x
   JOIN current_teams c ON c.id=t.id AND c.member_ids ? x),'[]'),
 project_ids=coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements_text(t.project_ids) x
   JOIN current_teams c ON c.id=t.id AND c.project_ids ? x),'[]'),
 version=version+1 WHERE NOT EXISTS
 (SELECT FROM current_teams c WHERE c.id=t.id AND t.member_ids <@ c.member_ids AND t.project_ids <@ c.project_ids)
 RETURNING workspace_id,id
)
INSERT INTO audit_log(action,actor_id,actor_email,via,workspace_id,target)
 SELECT 'restore.team.restricted',:'operator',:'operator_email','restore',workspace_id,id::text FROM changed;
DELETE FROM area_member a WHERE NOT EXISTS (SELECT FROM current_areas c WHERE c.area_id=a.area_id AND c.user_id=a.user_id AND c.role=a.role);
DELETE FROM project_grant g WHERE NOT EXISTS (SELECT FROM current_grants c WHERE c.project_id=g.project_id AND c.user_id=g.user_id AND c.area_id=g.area_id);
DELETE FROM task_grant g WHERE NOT EXISTS (SELECT FROM current_tasks c WHERE c.task_id=g.task_id AND c.user_id=g.user_id);

WITH denied AS (
 UPDATE share_link l SET revoked_at=now(),version=version+1 WHERE revoked_at IS NULL AND NOT EXISTS
 (SELECT FROM current_links c JOIN current_projects p ON p.id=l.project_id WHERE c.kind='share' AND c.id=l.id
 AND c.rights=to_jsonb(l)-'access_count'-'last_access_at') RETURNING *
), blocked AS (
 UPDATE project_link l SET revoked_at=now(),version=version+1 WHERE revoked_at IS NULL AND NOT EXISTS
 (SELECT FROM current_links c JOIN current_projects p ON p.id=l.project_id WHERE c.kind='project' AND c.id=l.id
 AND c.rights=to_jsonb(l)-'last_used_at') RETURNING *
)
INSERT INTO audit_log(action,actor_id,actor_email,via,workspace_id,project_id,target)
 SELECT 'restore.share.revoked',:'operator',:'operator_email','restore',workspace_id,project_id,id::text FROM denied
 UNION ALL SELECT 'restore.link.revoked',:'operator',:'operator_email','restore',workspace_id,project_id,id::text FROM blocked;
DELETE FROM project_member m USING link_guest g,project_link l
 WHERE g.user_id=m.user_id AND g.project_id=m.project_id AND g.link_id=l.id AND l.revoked_at IS NOT NULL;
INSERT INTO audit_log(action,actor_id,actor_email,via,detail)
 SELECT 'restore.access.checked',:'operator',:'operator_email','restore',jsonb_build_object('members', (SELECT count(*) FROM project_member),
 'shares',(SELECT count(*) FROM share_link WHERE revoked_at IS NULL),'links',(SELECT count(*) FROM project_link WHERE revoked_at IS NULL));
