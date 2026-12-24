import { allows, policyMessage } from '../policies/rules.js';
import type { GuestAccess, ProjectRole } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { forbidden, notFound, projectArchived } from '../../app/errors.js';
import { db, type Tx } from '../../platform/db/index.js';
import { getWorkspace, membership as workspaceMembership } from '../workspaces/repository.js';
import { accessFor, areaOf, hypotheticalGuestAccess, seesTask, seesTool, toolOfKind, toolOfPath, type Access, type EntityKind } from '../access/service.js';
import { guardGuest } from '../access/guests.js';
import { currentRequest } from '../../platform/request.js';
import { getProject, membership } from './repository.js';
import { todayIn } from '@werft/domain';
import { config } from '../../app/config.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Projektzugriff (Konzept „Rollen, Rechte“, ADR 0003/0006):
 * - nur aktive Mitglieder des Workspaces UND Mitglieder des Projekts; sonst 404 (nichts verraten)
 * - Workspace-Admins sehen Projektinhalte nur nach Beitritt (Notfallzugriff folgt gesondert)
 * - `lead` verwaltet das Projekt; Gäste folgen mit dem Modul `sharing` (Stufe 2)
 */
export async function requireProject(user: SessionUser, projectId: string, needed: ProjectRole = 'member', q: Tx | typeof db = db) {
  const r = await membershipCheck(user, projectId, needed, q);
  // Gäste (P15) und Mitglieder mit Zugangsprofil (ADR 0063): Schreibwege nur nach fester Liste und Stufe
  guardStage(r);
  return r;
}

async function membershipCheck(user: SessionUser, projectId: string, needed: ProjectRole, q: Tx | typeof db) {
  if (!uuid.test(projectId)) throw notFound();
  const p = await getProject(q, projectId);
  if (!p) throw notFound();
  const ws = await getWorkspace(q, p.workspaceId);
  if (!ws) throw notFound();
  const wm = await workspaceMembership(q, p.workspaceId, user.id);
  if (!wm || wm.suspended) throw notFound();
  // ADR 0282: API access (also MCP) can be switched off per workspace or instance
  const via = currentRequest()?.via;
  if ((via === 'api' || via === 'mcp') && !allows(ws.settings?.policies, 'apiTokens')) throw forbidden(policyMessage('apiTokens'));
  // ADR 0370: CalDAV accesses have their own policy and see only their own workspace
  if (via === 'caldav') {
    if (currentRequest()?.workspaceScope !== ws.id) throw notFound();
    // ADR 0374: only the projects chosen for this access exist for it
    if (!currentRequest()?.projectScope?.includes(projectId)) throw notFound();
    if (!allows(ws.settings?.policies, 'caldav')) throw forbidden(policyMessage('caldav'));
  }
  const pm = await membership(q, projectId, user.id);
  if (!pm || !guestActive(pm, p)) throw notFound();
  // P21: Vorschau „Als Gast ansehen“ – die Projektleitung sieht mit den Augen eines Gastes, ändern geht nicht
  const viewAs = currentRequest()?.viewAs;
  if (viewAs && viewAs !== user.id && pm.role === 'lead') {
    // W09: geplanter Umfang vor dem Einladen (`~scope:<stufe>:<ganz 0|1>:<Bereich,…>`) – sonst ein bestehender Gast
    const planned = plannedScope(viewAs);
    if (!planned) {
      const g = await membership(q, projectId, viewAs);
      if (!g || g.role !== 'guest') throw notFound();
    }
    if (currentRequest()!.method !== 'GET' && currentRequest()!.method !== 'HEAD') throw forbidden('In der Vorschau „Als Gast ansehen“ lässt sich nichts ändern.');
    if (needed === 'lead') throw forbidden('In der Vorschau „Als Gast ansehen“ gibt es keine Verwaltung.');
    const access = planned ? await hypotheticalGuestAccess(q, projectId, planned) : await accessFor(q, projectId, viewAs, 'guest');
    guardTool(access);
    return { project: p, role: 'guest' as const, access: { ...access, preview: true } };
  }
  // ADR 0125: im Papierkorb – nur noch die Wege des Papierkorbs, nur für die Leitung; für alle anderen unbekannt
  if (p.trashedAt) guardTrashed(projectId, pm.role);
  if (needed === 'lead' && pm.role !== 'lead') throw forbidden('Das darf nur die Projektleitung.');
  if (p.archivedAt && !p.trashedAt) guardArchived(projectId);
  const access = await accessFor(q, projectId, user.id, pm.role);
  guardTool(access);
  return { project: p, role: pm.role, access };
}

/** ADR 0235: Wege eines für diesen Gast verborgenen Werkzeugs gibt es für ihn nicht (404 – nichts verraten) */
function guardTool(access: Access) {
  if (!access.tools) return;
  const path = currentRequest()?.path;
  const tool = path ? toolOfPath(path) : undefined;
  if (tool && !seesTool(access, tool)) throw notFound();
}

/**
 * Zugang über einen Inhalt (Aufgabe, Datei, Seite …): Projekt ermitteln, Mitgliedschaft prüfen und den
 * Zugriffsbereich (P15). Unbekannt, fremd und verborgen sehen gleich aus: 404.
 */
export async function requireEntity(user: SessionUser, kind: EntityKind, id: string, needed: ProjectRole = 'member') {
  if (!uuid.test(id)) throw notFound();
  const e = await areaOf(db, kind, id);
  if (!e) throw notFound();
  const r = await membershipCheck(user, e.projectId, needed, db);
  // ADR 0235: Inhalte verborgener Werkzeuge sind unbekannt
  const tool = toolOfKind(kind);
  if (tool && !seesTool(r.access, tool)) throw notFound();
  // erst Sichtbarkeit (verborgen = unbekannt), dann Gast-Rechte – sonst verriete 403 die Existenz
  if (!(e.taskId ? seesTask(r.access, { id: e.taskId, areaId: e.areaId }) : r.access.sees(e.areaId))) throw notFound();
  guardStage(r);
  return { ...r, areaId: e.areaId };
}

/**
 * ADR 0122: Archiviert = nur lesen, für alle. Erlaubt bleiben Wiederherstellen (PATCH Projekt – der Dienst lässt dann nur
 * `archived` zu), Kopieren als neues Projekt, persönliche Merker (Favorit) und das Beenden eines eigenen Timers.
 */
const ARCHIVE_ALLOWED: [string, RegExp][] = [
  ['POST', /^\/api\/projects\/[0-9a-f-]{36}\/workspace$/],
  ['PATCH', /^\/api\/projects\/[0-9a-f-]{36}$/],
  ['POST', /^\/api\/projects\/[0-9a-f-]{36}\/duplicate$/],
  ['PUT', /^\/api\/projects\/[0-9a-f-]{36}\/favorite$/],
  ['PUT', /^\/api\/projects\/[0-9a-f-]{36}\/place$/],
  ['POST', /^\/api\/projects\/[0-9a-f-]{36}\/trash$/],
  ['POST', /^\/api\/projects\/[0-9a-f-]{36}\/timer\/stop$/],
];
function guardArchived(projectId: string) {
  const req = currentRequest();
  if (!req || req.method === 'GET' || req.method === 'HEAD') return;
  if (ARCHIVE_ALLOWED.some(([m, re]) => m === req.method && re.test(req.path) && req.path.includes(projectId))) return;
  throw projectArchived();
}

const TRASH_ALLOWED: [string, RegExp][] = [
  ['GET', /^\/api\/projects\/[0-9a-f-]{36}\/workspace-preview$/],
  ['POST', /^\/api\/projects\/[0-9a-f-]{36}\/workspace$/],
  ['GET', /^\/api\/projects\/[0-9a-f-]{36}$/],
  ['GET', /^\/api\/projects\/[0-9a-f-]{36}\/delete-preview$/],
  ['GET', /^\/api\/projects\/[0-9a-f-]{36}\/export\.json$/],
  ['POST', /^\/api\/projects\/[0-9a-f-]{36}\/untrash$/],
];
function guardTrashed(projectId: string, role: string) {
  const req = currentRequest();
  if (role === 'lead' && req && TRASH_ALLOWED.some(([m, re]) => m === req.method && re.test(req.path) && req.path.includes(projectId))) return;
  throw notFound();
}

function guardStage(r: { role: string; access: { guest?: GuestAccess; stage?: GuestAccess } }) {
  if (r.role === 'guest') guardGuest(r.access.guest ?? 'view');
  else if (r.access.stage) guardGuest(r.access.stage);
}

/** Für den Live-Abgleich: darf diese Person den Strom des Projekts lesen? */
export async function canReadProject(userId: string, projectId: string): Promise<boolean> {
  const p = await getProject(db, projectId);
  if (!p || p.trashedAt || !(await getWorkspace(db, p.workspaceId))) return false;
  const wm = await workspaceMembership(db, p.workspaceId, userId);
  if (!wm || wm.suspended) return false;
  const pm = await membership(db, projectId, userId);
  return !!pm && guestActive(pm, p);
}

/**
 * W09: geplanter Gast-Umfang aus der Vorschau-Kennung; null = keine gültige Planung. ADR 0235: optional
 * `:w=<Werkzeug,…>` (freigegebene Werkzeuge; leer = nur Aufgaben).
 */
function plannedScope(viewAs: string): { access: GuestAccess; whole: boolean; areaIds: string[]; tools?: string[] } | null {
  const m = /^~scope:(view|comment|execute|edit):([01]):([0-9a-f,-]{0,800})(?::w=([a-z,]{0,120}))?$/.exec(viewAs);
  if (!m) return null;
  const areaIds = m[3] ? m[3].split(',').filter((x) => uuid.test(x)) : [];
  if (m[2] === '0' && !areaIds.length) return null;
  return { access: m[1] as GuestAccess, whole: m[2] === '1', areaIds, ...(m[4] !== undefined ? { tools: m[4] ? m[4].split(',') : [] } : {}) };
}

/**
 * W09/W10: Gäste nur bis zum Ende ihres Zugangs und nie während der Notfallsperre – geprüft bei jedem Zugriffsentscheid
 * (der Ablauf-Auftrag räumt danach auf und beendet offene Verbindungen).
 */
function guestActive(pm: { role: string; guestUntil: string | null }, p: { settings: { externalLock?: unknown } | null }) {
  if (pm.role !== 'guest') return true;
  if (p.settings?.externalLock) return false;
  return !pm.guestUntil || pm.guestUntil >= todayIn(config.timeZone);
}

/** Zugriffsbereich für den Live-Abgleich und die Seiten-Räume; null = kein Zugang zum Projekt */
export async function projectAccess(userId: string, projectId: string) {
  if (!(await canReadProject(userId, projectId))) return null;
  const pm = await membership(db, projectId, userId);
  return pm ? accessFor(db, projectId, userId, pm.role) : null;
}
