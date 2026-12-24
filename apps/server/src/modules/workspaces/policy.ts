import { allows, policyMessage } from '../policies/rules.js';
import { currentRequest } from '../../platform/request.js';
import { workspaceRoleAtLeast, type WorkspaceRole } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { forbidden, notFound } from '../../app/errors.js';
import { db, type Tx } from '../../platform/db/index.js';
import { getWorkspace, membership } from './repository.js';

/**
 * Zugriffsregeln des Moduls (Konzept, Abschnitt „Rollen, Rechte und Teilen“):
 * - Inhalte eines Workspaces sehen nur aktive Mitglieder. Instanz-Admins legen Workspaces an, sehen aber
 *   keine Inhalte (Entscheidung „Admin-Sicht“ / „Mandanten“).
 * - Wer kein aktives Mitglied ist, bekommt 404 – die Existenz eines fremden Workspaces wird nicht verraten.
 */
export async function requireWorkspace(user: SessionUser, workspaceId: string, needed: WorkspaceRole = 'member', q: Tx | typeof db = db) {
  if (!/^[0-9a-f-]{36}$/.test(workspaceId)) throw notFound();
  const ws = await getWorkspace(q, workspaceId);
  if (!ws) throw notFound();
  const m = await membership(q, workspaceId, user.id);
  if (!m || m.suspended) throw notFound();
  // Gäste (P15) sehen vom Workspace nur ihn selbst und ihre Projekte – alles andere gibt es für sie nicht
  if (m.role === 'guest' && needed !== 'guest') throw notFound();
  // ADR 0282: API access (also MCP) can be switched off per workspace or instance
  const via = currentRequest()?.via;
  if ((via === 'api' || via === 'mcp') && !allows(ws.settings?.policies, 'apiTokens')) throw forbidden(policyMessage('apiTokens'));
  // ADR 0370: CalDAV accesses have their own policy and see only their own workspace
  if (via === 'caldav') {
    if (currentRequest()?.workspaceScope !== ws.id) throw notFound();
    if (!allows(ws.settings?.policies, 'caldav')) throw forbidden(policyMessage('caldav'));
  }
  if (!workspaceRoleAtLeast(m.role, needed)) throw forbidden('Das dürfen nur Administratorinnen und Administratoren des Workspaces.');
  return { workspace: ws, role: m.role };
}

export function requireInstanceAdmin(user: SessionUser): void {
  if (!user.isInstanceAdmin) throw forbidden('Neue Workspaces legt die Instanz-Administration an.');
}

/** F7, ADR 0282: a part of the administration – full instance admins or people with that delegated scope */
export function requireAdminScope(user: SessionUser, scope: 'users' | 'audit' | 'workspaces'): void {
  if (!user.isInstanceAdmin && !user.adminScopes?.includes(scope)) throw forbidden('Das darf nur die Instanz-Administration oder wer diesen Teil der Verwaltung übertragen bekommen hat.');
}

/** Für den Live-Abgleich: darf diese Person den Strom des Workspaces lesen? */
export async function canReadWorkspace(userId: string, workspaceId: string): Promise<boolean> {
  const m = await membership(db, workspaceId, userId);
  // Der Workspace-Strom trägt Mitglieder und Einladungen – nichts für Gäste
  return !!m && !m.suspended && m.role !== 'guest' && !!(await getWorkspace(db, workspaceId));
}
