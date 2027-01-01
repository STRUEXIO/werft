import { guestAccessAtLeast, type GuestAccess } from '@werft/domain';
import { forbidden } from '../../app/errors.js';
import { currentRequest } from '../../platform/request.js';

/**
 * What guests are allowed to write (P15, ADR 0018) – everything else is forbidden (list instead of exceptions).
 * Reading is regulated by the access area. Never: delete, settings (project, lists, statuses, labels, sections,
 * areas, members), invite, assign content to another area.
 */
const id = '[0-9a-f-]{36}';
type Rule = [method: string, pattern: RegExp, needed: GuestAccess];
const r = (method: string, path: string, needed: GuestAccess): Rule => [method, new RegExp(`^/api${path.replaceAll(':id', id)}$`), needed];

const RULES: Rule[] = [
  // Personal: at each stage
  r('PUT', '/tasks/:id/my-day', 'view'),
  r('PUT', '/tasks/:id/follow', 'view'),
  r('PUT', '/tasks/:id/reminder', 'view'),
  r('POST', '/projects/:id/views', 'view'),
  r('PATCH', '/views/:id', 'view'),
  r('DELETE', '/views/:id', 'view'),
  r('POST', '/topics/:id/read', 'view'),
  r('POST', '/projects/:id/talk/read', 'view'),
  r('PUT', '/projects/:id/talk/settings', 'view'),
  r('POST', '/projects/:id/calendar-feed', 'view'),
  r('PUT', '/files/:id/seen', 'view'),
  // ADR 0122/0124: own lobby (favorite, folder)
  r('PUT', '/projects/:id/favorite', 'view'),
  r('PUT', '/projects/:id/place', 'view'),
  r('DELETE', '/projects/:id/calendar-feed', 'view'),
  // Commentary
  r('POST', '/projects/:id/talk-attachments', 'comment'),
  r('POST', '/tasks/:id/comments', 'comment'),
  r('POST', '/tasks/:id/comments/complete', 'execute'),
  r('PATCH', '/comments/:id', 'comment'),
  r('POST', '/comments/:id/reactions', 'comment'),
  r('POST', '/pages/:id/comments', 'comment'),
  r('PATCH', '/page-comments/:id', 'comment'),
  r('POST', '/projects/:id/topics', 'comment'),
  r('PATCH', '/topics/:id', 'comment'),
  r('POST', '/topics/:id/posts', 'comment'),
  // ADR 0220: Comments on the journal entry
  r('POST', '/journal/:id/comments', 'comment'),
  r('DELETE', '/journal/:id/comments/:id', 'comment'),
  r('PATCH', '/talk-posts/:id', 'comment'),
  r('POST', '/projects/:id/chat', 'comment'),
  r('PATCH', '/talk-messages/:id', 'comment'),
  r('PUT', '/topics/:id/reactions', 'comment'),
  r('PUT', '/talk-posts/:id/reactions', 'comment'),
  r('PUT', '/talk-messages/:id/reactions', 'comment'),
  // Project Island W08: feedback on files (clearing with “commenting” only own – checks the service)
  r('POST', '/files/:id/comments', 'comment'),
  r('PATCH', '/files/:id/comments/:id', 'comment'),
  // Run (ADR 0063): Do, reopen, status, check checklist – which fields check the route
  r('PATCH', '/tasks/:id', 'execute'),
  r('POST', '/tasks/:id/board', 'execute'),
  r('PUT', '/tasks/:id/binding', 'edit'),
  r('POST', '/tasks/:id/next-step', 'edit'),
  r('POST', '/tasks/:id/reopen', 'execute'),
  r('PATCH', '/checklist/:id', 'execute'),
  // Editing (Journal: real guests are also rejected in the module policy)
  r('POST', '/projects/:id/journal', 'edit'),
  r('PATCH', '/journal/:id', 'edit'),
  r('PUT', '/journal/:id/area', 'edit'),
  r('POST', '/journal/:id/area-move', 'edit'),
  r('POST', '/topics/:id/area-move', 'edit'),
  r('POST', '/projects/:id/tasks', 'edit'),
  r('POST', '/projects/:id/tasks/bulk', 'edit'),
  // 0.63: Import without new status/labels (checks the service)
  r('POST', '/projects/:id/tasks/import', 'edit'),
  r('PUT', '/tasks/:id/cover', 'edit'),
  r('DELETE', '/tasks/:id/cover', 'edit'),
  r('PATCH', '/tasks/:id/assignees', 'edit'),
  r('PATCH', '/tasks/:id/dependencies', 'edit'),
  r('POST', '/tasks/:id/related-task', 'edit'),
  r('PATCH', '/tasks/:id/labels', 'edit'),
  r('PATCH', '/tasks/:id/fields', 'edit'),
  r('POST', '/tasks/:id/move', 'edit'),
  r('POST', '/tasks/:id/checklist', 'edit'),
  r('POST', '/checklist/:id/move', 'edit'),
  r('POST', '/tasks/:id/checklist/:id/promote', 'edit'),
  r('POST', '/tasks/:id/attachments', 'edit'),
  r('POST', '/projects/:id/files', 'edit'),
  r('POST', '/projects/:id/files/text', 'edit'),
  r('PUT', '/files/:id/text', 'edit'),
  r('POST', '/projects/:id/files/link', 'edit'),
  r('PUT', '/files/:id/link', 'edit'),
  r('POST', '/files/:id/versions', 'edit'),
  r('POST', '/files/:id/versions/:id/restore', 'edit'),
  r('PATCH', '/files/:id', 'edit'),
  r('POST', '/files/:id/folder-move', 'edit'),
  r('POST', '/folders/:id/folder-move', 'edit'),
  // 0.152 (ADR 0154): Assign existing tags; personal file views (shared checks the service)
  r('POST', '/projects/:id/files/tags', 'edit'),
  // 0.153 (ADR 0155): Move selection to a folder (such as Move individually)
  r('POST', '/projects/:id/files/move', 'edit'),
  r('POST', '/projects/:id/file-views', 'view'),
  r('DELETE', '/projects/:id/file-views/:id', 'view'),
  r('PUT', '/files/:id/links', 'edit'),
  r('POST', '/projects/:id/folders', 'edit'),
  r('PATCH', '/folders/:id', 'edit'),
  r('POST', '/projects/:id/pages', 'edit'),
  r('PATCH', '/pages/:id', 'edit'),
  r('POST', '/pages/:id/move', 'edit'),
  r('POST', '/pages/:id/assets', 'edit'),
  r('POST', '/pages/:id/versions', 'edit'),
  r('POST', '/pages/:id/versions/:id/restore', 'edit'),
  r('POST', '/topics/:id/task', 'edit'),
  r('POST', '/topics/:id/decisions', 'edit'),
  // Stage C: requested guests take off (each level – also “look”)
  r('POST', '/approvals/:id/decide', 'view'),
  // ADR 0077: Recording decision – only the responsible person (checks the service), also a named guest
  r('POST', '/decisions/:id/record', 'view'),
  // ADR 0083: own use – agree/cancel only the assigned person (checks the service)
  r('POST', '/projects/:id/shifts/:id/respond', 'view'),
  // ADR 0101: own response to a term participation (checks the service: only participants)
  r('POST', '/events/:id/response', 'view'),
  // ADR 0307: Vote is like replying to an event
  r('PUT', '/projects/:id/polls/:id/vote', 'view'),
  r('POST', '/talk-posts/:id/task', 'edit'),
  r('POST', '/talk-messages/:id/task', 'edit'),
  // ADR 0215: Task from task comment
  r('POST', '/comments/:id/task', 'edit'),
  r('POST', '/files/:id/comments/:id/task', 'edit'),
  r('PUT', '/files/:id/comments/:id/task', 'edit'),
  r('POST', '/pages/:id/task', 'edit'),
];

/** Can a guest with this level make this request? */
export function guestMay(level: GuestAccess, method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return true;
  return RULES.some(([m, p, needed]) => m === method && p.test(path) && guestAccessAtLeast(level, needed));
}

/** Checks the current request (from `requireProject`); nothing outside of a request (jobs, live) */
export function guardGuest(level: GuestAccess) {
  const req = currentRequest();
  if (!req) return;
  if (!guestMay(level, req.method, req.path)) throw forbidden(level === 'view' ? 'Du kannst hier nur ansehen.' : 'Das ist für deinen Zugang nicht freigegeben.');
}

/** ADR 0063: Fields that can change the Run level on a task */
const EXECUTE_TASK_FIELDS = new Set(['statusId', 'completed']);

/** Run: only done/status on tasks, only tick off checklists – otherwise 403 (before) `runOperation` */
export function guardExecute(level: GuestAccess, patch: object, kind: 'task' | 'checklist') {
  if (level !== 'execute') return;
  const allowed = kind === 'task' ? EXECUTE_TASK_FIELDS : new Set(['done']);
  if (Object.keys(patch).some((k) => !allowed.has(k))) throw forbidden('Mit „Ausführen“ kannst du Aufgaben erledigen, den Status setzen und Checklisten abhaken – mehr nicht.');
}
