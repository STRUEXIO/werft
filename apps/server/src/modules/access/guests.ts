import { guestAccessAtLeast, type GuestAccess } from '@werft/domain';
import { forbidden } from '../../app/errors.js';
import { currentRequest } from '../../platform/request.js';

/**
 * Was Gäste schreiben dürfen (P15, ADR 0018) – alles andere ist verboten (Liste statt Ausnahmen). Lesen regelt der
 * Zugriffsbereich. Nie: löschen, Einstellungen (Projekt, Listen, Status, Labels, Abschnitte, Bereiche, Mitglieder),
 * einladen, Inhalte einem anderen Bereich zuordnen.
 */
const id = '[0-9a-f-]{36}';
type Rule = [method: string, pattern: RegExp, needed: GuestAccess];
const r = (method: string, path: string, needed: GuestAccess): Rule => [method, new RegExp(`^/api${path.replaceAll(':id', id)}$`), needed];

const RULES: Rule[] = [
  // Persönliches: in jeder Stufe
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
  // ADR 0122/0124: eigene Lobby (Favorit, Ordner)
  r('PUT', '/projects/:id/favorite', 'view'),
  r('PUT', '/projects/:id/place', 'view'),
  r('DELETE', '/projects/:id/calendar-feed', 'view'),
  // Kommentieren
  r('POST', '/projects/:id/talk-attachments', 'comment'),
  r('POST', '/tasks/:id/comments', 'comment'),
  r('PATCH', '/comments/:id', 'comment'),
  r('POST', '/comments/:id/reactions', 'comment'),
  r('POST', '/pages/:id/comments', 'comment'),
  r('PATCH', '/page-comments/:id', 'comment'),
  r('POST', '/projects/:id/topics', 'comment'),
  r('PATCH', '/topics/:id', 'comment'),
  r('POST', '/topics/:id/posts', 'comment'),
  // ADR 0220: Kommentare am Journaleintrag
  r('POST', '/journal/:id/comments', 'comment'),
  r('DELETE', '/journal/:id/comments/:id', 'comment'),
  r('PATCH', '/talk-posts/:id', 'comment'),
  r('POST', '/projects/:id/chat', 'comment'),
  r('PATCH', '/talk-messages/:id', 'comment'),
  r('PUT', '/topics/:id/reactions', 'comment'),
  r('PUT', '/talk-posts/:id/reactions', 'comment'),
  r('PUT', '/talk-messages/:id/reactions', 'comment'),
  // Projektinsel W08: Rückmeldungen an Dateien (Klären mit „Kommentieren“ nur eigene – prüft der Dienst)
  r('POST', '/files/:id/comments', 'comment'),
  r('PATCH', '/files/:id/comments/:id', 'comment'),
  // Ausführen (ADR 0063): erledigen, wieder öffnen, Status, Checkliste abhaken – welche Felder, prüft die Route
  r('PATCH', '/tasks/:id', 'execute'),
  r('POST', '/tasks/:id/board', 'execute'),
  r('PUT', '/tasks/:id/binding', 'edit'),
  r('POST', '/tasks/:id/next-step', 'edit'),
  r('POST', '/tasks/:id/reopen', 'execute'),
  r('PATCH', '/checklist/:id', 'execute'),
  // Bearbeiten (Journal: echte Gäste werden zusätzlich in der Modul-Policy abgewiesen)
  r('POST', '/projects/:id/journal', 'edit'),
  r('PATCH', '/journal/:id', 'edit'),
  r('PUT', '/journal/:id/area', 'edit'),
  r('POST', '/journal/:id/area-move', 'edit'),
  r('POST', '/topics/:id/area-move', 'edit'),
  r('POST', '/projects/:id/tasks', 'edit'),
  r('POST', '/projects/:id/tasks/bulk', 'edit'),
  // 0.63: Import ohne neue Status/Labels (prüft der Dienst)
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
  // 0.152 (ADR 0154): vorhandene Tags zuweisen; persönliche Datei-Ansichten (geteilt prüft der Dienst)
  r('POST', '/projects/:id/files/tags', 'edit'),
  // 0.153 (ADR 0155): Auswahl in einen Ordner verschieben (wie einzelnes Verschieben)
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
  // Etappe C: angefragte Gäste nehmen ab (jede Stufe – auch „ansehen“)
  r('POST', '/approvals/:id/decide', 'view'),
  // ADR 0077: Entscheidung festhalten – nur die verantwortliche Person (prüft der Dienst), auch ein namentlicher Gast
  r('POST', '/decisions/:id/record', 'view'),
  // ADR 0083: eigener Einsatz – zu-/absagen nur die eingeteilte Person (prüft der Dienst)
  r('POST', '/projects/:id/shifts/:id/respond', 'view'),
  // ADR 0101: eigene Antwort auf eine Termin-Beteiligung (prüft der Dienst: nur Beteiligte)
  r('POST', '/events/:id/response', 'view'),
  // ADR 0307: abstimmen ist wie zu einem Termin antworten
  r('PUT', '/projects/:id/polls/:id/vote', 'view'),
  r('POST', '/talk-posts/:id/task', 'edit'),
  r('POST', '/talk-messages/:id/task', 'edit'),
  // ADR 0215: Aufgabe aus Aufgabenkommentar
  r('POST', '/comments/:id/task', 'edit'),
  r('POST', '/files/:id/comments/:id/task', 'edit'),
  r('PUT', '/files/:id/comments/:id/task', 'edit'),
  r('POST', '/pages/:id/task', 'edit'),
];

/** Darf ein Gast mit dieser Stufe diese Anfrage stellen? */
export function guestMay(level: GuestAccess, method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return true;
  return RULES.some(([m, p, needed]) => m === method && p.test(path) && guestAccessAtLeast(level, needed));
}

/** Prüft die laufende Anfrage (aus `requireProject`); außerhalb einer Anfrage (Aufträge, Live) nichts */
export function guardGuest(level: GuestAccess) {
  const req = currentRequest();
  if (!req) return;
  if (!guestMay(level, req.method, req.path)) throw forbidden(level === 'view' ? 'Du kannst hier nur ansehen.' : 'Das ist für deinen Zugang nicht freigegeben.');
}

/** ADR 0063: Felder, die die Stufe „Ausführen“ an einer Aufgabe ändern darf */
const EXECUTE_TASK_FIELDS = new Set(['statusId', 'completed']);

/** Ausführen: nur Erledigt/Status an Aufgaben, nur Abhaken an Checklisten – sonst 403 (vor `runOperation`) */
export function guardExecute(level: GuestAccess, patch: object, kind: 'task' | 'checklist') {
  if (level !== 'execute') return;
  const allowed = kind === 'task' ? EXECUTE_TASK_FIELDS : new Set(['done']);
  if (Object.keys(patch).some((k) => !allowed.has(k))) throw forbidden('Mit „Ausführen“ kannst du Aufgaben erledigen, den Status setzen und Checklisten abhaken – mehr nicht.');
}
