import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ExternalAccessDto, ExternalAccessListDto, ExternalLockPreviewDto, ExternalLockResultDto, ExternalProjectDto, ExternalState } from '@werft/contracts';
import { isLinkGuestEmail, todayIn, type GuestAccess } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { config } from '../../app/config.js';
import { notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import * as guests from '../projects/guests.js';
import { removeMember } from '../projects/service.js';
import * as shares from '../shares/service.js';
import * as projectLinks from '../projectlinks/service.js';
import * as webhooks from '../integrations/webhooks.js';
import { openGuestInvitations, withdrawGuestInvitation } from '../workspaces/service.js';

/**
 * Projektinsel W10 „Externe Zugriffe“: fasst die bestehenden Quellen zusammen (Gastmitgliedschaft, ruhende Zugänge,
 * Gast-Einladungen, Freigabelinks, Kalender-Abos) – ohne eigene Rechteverwaltung. Sichtbar ist je Rolle nur der
 * zulässige Ausschnitt:
 * - Instanz-Administration: alle Workspaces,
 * - Workspace-Administration: ihr Workspace,
 * - Projektleitung: ihre Projekte.
 * Inhaltstitel (Linkziele) nur für Projektmitglieder; nie Passwörter oder Token.
 */

const { project, workspace, workspaceMember, projectMember, user, guestHold, formerMember, invitation, calendarFeed, projectGrant, taskGrant } = schema;
const today = () => todayIn(config.timeZone);

interface Scope {
  projects: ExternalProjectDto[];
  workspaces: { id: string; name: string }[];
  /** Projekte, in denen die Person Mitglied ist (dort auch Inhaltstitel) */
  member: Set<string>;
}

/** Zulässiger Ausschnitt der anfragenden Person */
export async function scopeOf(actor: SessionUser): Promise<Scope> {
  const all = await db
    .select({ id: project.id, name: project.name, workspaceId: project.workspaceId, settings: project.settings, wsName: workspace.name })
    .from(project)
    .innerJoin(workspace, eq(workspace.id, project.workspaceId))
    .where(and(isNull(project.archivedAt), isNull(workspace.archivedAt)));
  const wsRoles = await db.select({ id: workspaceMember.workspaceId, role: workspaceMember.role, suspended: workspaceMember.suspended }).from(workspaceMember).where(eq(workspaceMember.userId, actor.id));
  const adminOf = new Set(wsRoles.filter((w) => w.role === 'admin' && !w.suspended).map((w) => w.id));
  const activeWs = new Set(wsRoles.filter((w) => !w.suspended).map((w) => w.id));
  const pms = await db.select({ projectId: projectMember.projectId, role: projectMember.role }).from(projectMember).where(eq(projectMember.userId, actor.id));
  const leadOf = new Set(pms.filter((m) => m.role === 'lead').map((m) => m.projectId));
  const member = new Set(pms.filter((m) => m.role !== 'guest').map((m) => m.projectId));
  const allowed = all.filter((p) => actor.isInstanceAdmin || adminOf.has(p.workspaceId) || (leadOf.has(p.id) && activeWs.has(p.workspaceId)));
  const workspaces = new Map(allowed.map((p) => [p.workspaceId, p.wsName]));
  return {
    projects: allowed.map((p) => ({ id: p.id, name: p.name, workspaceId: p.workspaceId, lock: p.settings?.externalLock ?? null })).sort((a, b) => a.name.localeCompare(b.name, 'de')),
    workspaces: [...workspaces].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'de')),
    member,
  };
}

function requireAllowed(scope: Scope, projectId: string) {
  const p = scope.projects.find((x) => x.id === projectId);
  if (!p) throw notFound();
  return p;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
function scopeText(whole: boolean, areas: number, tasks: number) {
  if (whole) return 'Ganzes Projekt';
  const parts = [areas ? plural(areas, 'Bereich', 'Bereiche') : '', tasks ? plural(tasks, 'Aufgabe', 'Aufgaben') : ''].filter(Boolean);
  return parts.join(' + ') || 'Ausschnitt';
}

const LINK_GUEST_NOTE = 'über Projektlink · Name selbst angegeben';

const ORDER: Record<ExternalState, number> = { active: 0, open: 1, locked: 2, expired: 3, ended: 4, revoked: 5 };

export async function list(actor: SessionUser): Promise<ExternalAccessListDto> {
  const scope = await scopeOf(actor);
  const ids = scope.projects.map((p) => p.id);
  const byProject = new Map(scope.projects.map((p) => [p.id, p]));
  const wsName = new Map(scope.workspaces.map((w) => [w.id, w.name]));
  const items: ExternalAccessDto[] = [];
  const base = (projectId: string) => {
    const p = byProject.get(projectId)!;
    return { workspace: { id: p.workspaceId, name: wsName.get(p.workspaceId) ?? '' }, project: { id: p.id, name: p.name } };
  };
  if (ids.length) {
    // Gastzugänge (aktiv; Ende erreicht, aber noch nicht aufgeräumt = abgelaufen)
    const active = await db
      .select({ m: projectMember, name: user.name, email: user.email })
      .from(projectMember)
      .innerJoin(user, eq(user.id, projectMember.userId))
      .where(and(inArray(projectMember.projectId, ids), eq(projectMember.role, 'guest')));
    const grants = await db.select({ projectId: projectGrant.projectId, userId: projectGrant.userId, n: sql<number>`count(*)::int` }).from(projectGrant).where(inArray(projectGrant.projectId, ids)).groupBy(projectGrant.projectId, projectGrant.userId);
    const tgrants = await db.select({ projectId: taskGrant.projectId, userId: taskGrant.userId, n: sql<number>`count(*)::int` }).from(taskGrant).where(inArray(taskGrant.projectId, ids)).groupBy(taskGrant.projectId, taskGrant.userId);
    const count = (rows: { projectId: string; userId: string; n: number }[], p: string, u: string) => rows.find((r) => r.projectId === p && r.userId === u)?.n ?? 0;
    for (const r of active) {
      const m = r.m;
      const expired = !!m.guestUntil && m.guestUntil < today();
      items.push({
        id: `guest:${m.projectId}:${m.userId}`,
        type: 'guest',
        state: byProject.get(m.projectId)!.lock ? 'locked' : expired ? 'expired' : 'active',
        ...base(m.projectId),
        who: r.name,
        email: isLinkGuestEmail(r.email) ? null : r.email,
        scope: scopeText(m.guestWhole, count(grants, m.projectId, m.userId), count(tgrants, m.projectId, m.userId)),
        access: (m.guestAccess ?? 'view') as GuestAccess,
        limits: [...(isLinkGuestEmail(r.email) ? [LINK_GUEST_NOTE] : []), ...(m.guestOnlyAssigned ? ['nur zugewiesene Aufgaben'] : [])],
        until: m.guestUntil,
        createdAt: m.createdAt.toISOString(),
        createdBy: null,
        lastUsedAt: null,
      });
    }
    // ruhende Zugänge
    const held = await db.select({ h: guestHold, name: user.name, email: user.email }).from(guestHold).innerJoin(user, eq(user.id, guestHold.userId)).where(inArray(guestHold.projectId, ids));
    for (const r of held) {
      const s = r.h.snapshot;
      items.push({
        id: `guest:${r.h.projectId}:${r.h.userId}`,
        type: 'guest',
        state: r.h.reason === 'expired' ? 'expired' : 'locked',
        ...base(r.h.projectId),
        who: r.name,
        email: isLinkGuestEmail(r.email) ? null : r.email,
        scope: scopeText(s.wholeProject, s.areaIds.length, s.taskIds.length),
        access: s.access,
        limits: [...(isLinkGuestEmail(r.email) ? [LINK_GUEST_NOTE] : []), ...(r.h.reason === 'links' ? ['ruht: Teilen per Link aus'] : []), ...(s.onlyAssigned ? ['nur eigene Aufgaben'] : []), ...(s.material === false ? ['ohne Material des Bereichs'] : [])],
        until: s.until,
        createdAt: s.since,
        createdBy: null,
        lastUsedAt: null,
      });
    }
    // beendete Gastzugänge (prüfbare Historie)
    const seen = new Set(items.map((i) => i.id));
    const former = await db.select({ f: formerMember, email: user.email }).from(formerMember).leftJoin(user, eq(user.id, formerMember.userId)).where(and(inArray(formerMember.projectId, ids), eq(formerMember.guest, true)));
    for (const r of former) {
      const id = `guest:${r.f.projectId}:${r.f.userId}`;
      if (seen.has(id)) continue;
      items.push({ id, type: 'guest', state: 'ended', ...base(r.f.projectId), who: r.f.name, email: isLinkGuestEmail(r.email) ? null : (r.email ?? null), scope: '–', access: null, limits: [`beendet am ${r.f.leftAt.toISOString().slice(0, 10)}`], until: null, createdAt: null, createdBy: null, lastUsedAt: null });
    }
    // Gast-Einladungen
    const wsIds = [...new Set(scope.projects.map((p) => p.workspaceId))];
    const invs = await db
      .select({ i: invitation, by: user.name })
      .from(invitation)
      .leftJoin(user, eq(user.id, invitation.invitedBy))
      .where(and(inArray(invitation.workspaceId, wsIds), eq(invitation.role, 'guest'), isNull(invitation.acceptedAt)))
      .orderBy(desc(invitation.createdAt))
      .limit(1000);
    for (const r of invs) {
      for (const e of r.i.guest?.projects ?? []) {
        if (!byProject.has(e.projectId)) continue;
        const state: ExternalState = r.i.revokedAt ? 'revoked' : r.i.expiresAt < new Date() ? 'expired' : byProject.get(e.projectId)!.lock ? 'locked' : 'open';
        items.push({
          id: `invitation:${r.i.id}:${e.projectId}`,
          type: 'invitation',
          state,
          ...base(e.projectId),
          who: r.i.email,
          email: r.i.email,
          scope: scopeText(e.wholeProject, e.areaIds.length, e.taskIds?.length ?? 0),
          access: e.access,
          limits: [...(e.onlyAssigned ? ['nur eigene Aufgaben'] : []), ...(e.material === false ? ['ohne Material des Bereichs'] : []), ...(e.until ? [`Zugang bis ${e.until}`] : [])],
          until: r.i.expiresAt.toISOString(),
          createdAt: r.i.createdAt.toISOString(),
          createdBy: r.by ?? null,
          lastUsedAt: null,
        });
      }
    }
    // Freigabelinks
    for (const l of await shares.linksOf(ids, scope.member, actor.id)) {
      const kindName = l.kind === 'page' ? 'Seite' : l.kind === 'file' ? 'Datei' : l.kind === 'folder' ? 'Ordner' : l.kind === 'journal' ? 'Projektjournal' : 'Aufgabe';
      items.push({
        id: `link:${l.id}`,
        type: 'link',
        state: l.revoked ? 'revoked' : l.expired ? 'expired' : byProject.get(l.projectId)!.lock ? 'locked' : 'active',
        ...base(l.projectId),
        who: 'Person mit diesem Link',
        email: null,
        scope: l.title ? `${kindName} „${l.title}“` : `${kindName} (Titel nur für Projektmitglieder)`,
        targetId: l.targetId,
        targetTitle: l.title,
        access: l.materialScope && !l.materialScope.view ? null : l.edit ? 'edit' : 'view',
        limits: [...(l.password ? ['Passwort'] : []), ...(l.materialScope ? !l.materialScope.view ? ['Nur Dateien abgeben'] : [l.materialScope.download ? 'Herunterladen erlaubt' : 'Kein Download', ...(l.materialScope.upload ? ['Neue Dateien hochladen'] : [])] : [])],
        until: l.expiresOn,
        createdAt: l.createdAt,
        createdBy: l.createdBy,
        lastUsedAt: l.lastAccessAt,
        kind: l.kind,
      });
    }
    // N01: Projektlinks (ganzes Projekt) – Zustand, Stufe, Linkgäste, letzte Nutzung
    for (const l of await projectLinks.linksOf(ids)) {
      items.push({
        id: `projectlink:${l.id}`,
        type: 'projectlink',
        state: l.revokedAt ? 'revoked' : l.expired ? 'expired' : byProject.get(l.projectId)!.lock ? 'locked' : 'active',
        ...base(l.projectId),
        who: 'Person mit diesem Link',
        email: null,
        scope: `Ganzes Projekt${l.label ? ` · „${l.label}“` : ''}`,
        access: l.access,
        limits: [...(l.hasPassword ? ['Passwort'] : []), `${l.guests.length} ${l.guests.length === 1 ? 'Linkgast' : 'Linkgäste'}`],
        until: l.expiresOn,
        createdAt: l.createdAt,
        createdBy: l.createdByName,
        lastUsedAt: l.lastUsedAt,
      });
    }
    // Kalender-Abos (persönliche geheime Adresse je Person und Projekt)
    const feeds = await db
      .select({ f: calendarFeed, name: user.name, email: user.email, role: projectMember.role })
      .from(calendarFeed)
      .innerJoin(user, eq(user.id, calendarFeed.userId))
      .innerJoin(projectMember, and(eq(projectMember.projectId, calendarFeed.projectId), eq(projectMember.userId, calendarFeed.userId)))
      .where(inArray(calendarFeed.projectId, ids));
    for (const r of feeds) {
      items.push({
        id: `feed:${r.f.id}`,
        type: 'feed',
        state: r.role === 'guest' && byProject.get(r.f.projectId)!.lock ? 'locked' : 'active',
        ...base(r.f.projectId),
        who: r.name,
        email: r.email,
        scope: r.role === 'guest' ? 'Kalender-Abo (Gast)' : 'Kalender-Abo',
        access: 'view',
        limits: [],
        until: null,
        createdAt: r.f.createdAt.toISOString(),
        createdBy: null,
        lastUsedAt: null,
      });
    }
    // ADR 0095: Webhooks – melden Änderungen nach außen (nur Kennungen); Notfallsperre pausiert sie
    const hooks = await db.select({ h: schema.projectWebhook, by: user.name }).from(schema.projectWebhook).leftJoin(user, eq(user.id, schema.projectWebhook.createdBy)).where(inArray(schema.projectWebhook.projectId, ids));
    for (const r of hooks) {
      const h = r.h;
      items.push({
        id: `webhook:${h.id}`,
        type: 'webhook',
        state: !h.active || h.stoppedAt ? 'ended' : byProject.get(h.projectId)!.lock ? 'locked' : 'active',
        ...base(h.projectId),
        who: new URL(h.url).host,
        email: null,
        scope: `Webhook: ${h.groups.join(', ')}`,
        access: null,
        limits: ['nur Art und Kennung der Änderung, keine Inhalte', ...(h.stoppedAt ? ['nach 24 h Fehlern gestoppt'] : [])],
        until: null,
        createdAt: h.createdAt.toISOString(),
        createdBy: r.by ?? null,
        lastUsedAt: h.lastDeliveryAt?.toISOString() ?? null,
      });
    }
  }
  items.sort((a, b) => ORDER[a.state] - ORDER[b.state] || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  return {
    items,
    projects: scope.projects,
    workspaces: scope.workspaces,
    excluded: [
      'Anmeldungen und Sitzungen von Mitgliedern – Verwaltung › Personen',
      'Passwort-Zurücksetzen und E-Mail-Bestätigung – kurzlebige Einmal-Links, kein Zugang zu Inhalten',
      'Einladungen als Mitglied – Verwaltung › Einladungen',
      'Push-Abos – je Gerät der Person, ohne Zugang zu Inhalten',
    ],
  };
}

/** Eine einzelne Freigabe beenden – über die Regeln ihrer Quelle */
export async function revoke(actor: SessionUser, id: string, opId: string): Promise<{ revoked: true }> {
  const scope = await scopeOf(actor);
  const [type, a, b] = id.split(':');
  if (type === 'guest' && a && b) {
    const p = requireAllowed(scope, a);
    if (await isMember(a, b)) {
      const r = await removeMember(actor, p.workspaceId, a, b, 'lead', opId);
      if (r.status >= 400) throw unprocessable('Der Zugang ließ sich nicht beenden.');
      return { revoked: true };
    }
    const r = await runOperation<{ revoked: true }>({ scope: p.workspaceId, actorId: actor.id, opId, kind: 'external.guest.end', request: { projectId: a, userId: b } }, 200, async (tx) => {
      if (!(await guests.dropHeldGuest(tx, a, b))) throw notFound('Diesen Zugang gibt es nicht mehr.');
      return { revoked: true as const };
    });
    return r.body as { revoked: true };
  }
  if (type === 'invitation' && a && b) {
    const p = requireAllowed(scope, b);
    const r = await runOperation<{ revoked: true }>({ scope: p.workspaceId, actorId: actor.id, opId, kind: 'external.invitation.revoke', request: { invitationId: a, projectId: b } }, 200, async (tx) => {
      await withdrawGuestInvitation(tx, p.workspaceId, a, b, actor.id, opId);
      return { revoked: true as const };
    });
    return r.body as { revoked: true };
  }
  if (type === 'link' && a) {
    const [l] = await db.select({ projectId: schema.shareLink.projectId }).from(schema.shareLink).where(eq(schema.shareLink.id, a));
    if (!l) throw notFound();
    const p = requireAllowed(scope, l.projectId);
    const r = await runOperation<{ revoked: true }>({ scope: p.workspaceId, actorId: actor.id, opId, kind: 'external.link.revoke', request: { linkId: a } }, 200, async (tx) => {
      if (!(await shares.revokeLink(tx, actor.id, a, opId))) throw notFound('Diesen Link gibt es nicht mehr.');
      return { revoked: true as const };
    });
    return r.body as { revoked: true };
  }
  if (type === 'projectlink' && a) {
    const [l] = await db.select({ projectId: schema.projectLink.projectId }).from(schema.projectLink).where(eq(schema.projectLink.id, a));
    if (!l) throw notFound();
    const p = requireAllowed(scope, l.projectId);
    const r = await runOperation<{ revoked: true }>({ scope: p.workspaceId, actorId: actor.id, opId, kind: 'external.projectlink.revoke', request: { linkId: a } }, 200, async (tx) => {
      if (!(await projectLinks.revokeTx(tx, actor, a, opId))) throw notFound('Diesen Link gibt es nicht mehr.');
      return { revoked: true as const };
    });
    return r.body as { revoked: true };
  }
  if (type === 'feed' && a) {
    const [f] = await db.select().from(calendarFeed).where(eq(calendarFeed.id, a));
    if (!f) throw notFound();
    const p = requireAllowed(scope, f.projectId);
    const r = await runOperation<{ revoked: true }>({ scope: p.workspaceId, actorId: actor.id, opId, kind: 'external.feed.revoke', request: { feedId: a } }, 200, async (tx) => {
      await tx.delete(calendarFeed).where(eq(calendarFeed.id, a));
      return { revoked: true as const };
    });
    return r.body as { revoked: true };
  }
  if (type === 'webhook' && a) {
    const [h] = await db.select({ projectId: schema.projectWebhook.projectId }).from(schema.projectWebhook).where(eq(schema.projectWebhook.id, a));
    if (!h) throw notFound();
    const p = requireAllowed(scope, h.projectId);
    const r = await runOperation<{ revoked: true }>({ scope: p.workspaceId, actorId: actor.id, opId, kind: 'external.webhook.revoke', request: { webhookId: a } }, 200, async (tx) => {
      if (!(await webhooks.removeTx(tx, actor, a, opId))) throw notFound('Diesen Webhook gibt es nicht mehr.');
      return { revoked: true as const };
    });
    return r.body as { revoked: true };
  }
  throw notFound();
}

async function isMember(projectId: string, userId: string) {
  const [m] = await db.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));
  return m?.role === 'guest';
}

/* ---------- Notfallsperre ---------- */

async function counts(q: Tx | typeof db, projectId: string, workspaceId: string): Promise<Omit<ExternalLockPreviewDto, 'locked'>> {
  const [g] = await q.select({ n: sql<number>`count(*)::int` }).from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.role, 'guest')));
  const invitations = (await openGuestInvitations(q, workspaceId, projectId)).length;
  const links = (await shares.activeLinkIds(q, projectId)).length + (await projectLinks.activeCount(q, projectId));
  const [f] = await q
    .select({ n: sql<number>`count(*)::int` })
    .from(calendarFeed)
    .innerJoin(projectMember, and(eq(projectMember.projectId, calendarFeed.projectId), eq(projectMember.userId, calendarFeed.userId)))
    .where(and(eq(calendarFeed.projectId, projectId), eq(projectMember.role, 'guest')));
  return { guests: g?.n ?? 0, invitations, links, feeds: f?.n ?? 0 };
}

export async function lockPreview(actor: SessionUser, projectId: string): Promise<ExternalLockPreviewDto> {
  const p = requireAllowed(await scopeOf(actor), projectId);
  return { ...(await counts(db, projectId, p.workspaceId)), locked: !!p.lock };
}

/**
 * Notfallsperre: wirkt beim Zugriffsentscheid (Gäste, Freigabelinks, Mitschreiben, Einladungen) und lässt alle
 * Gastzugänge ruhen (Live-Verbindungen und Kalender-Abos enden). Eine Operation – entweder alles oder nichts.
 */
export async function lock(actor: SessionUser, projectId: string, input: { opId: string; reason: string }) {
  const p = requireAllowed(await scopeOf(actor), projectId);
  let linkIds: string[] = [];
  const r = await runOperation<ExternalLockResultDto>({ scope: p.workspaceId, actorId: actor.id, opId: input.opId, kind: 'external.lock', request: { projectId, reason: input.reason } }, 200, async (tx) => {
    const [row] = await tx.select().from(project).where(eq(project.id, projectId)).for('update');
    if (!row) throw notFound();
    if (row.settings?.externalLock) throw unprocessable('Externe Zugriffe sind bereits gesperrt.');
    const before = await counts(tx, projectId, p.workspaceId);
    linkIds = await shares.activeLinkIds(tx, projectId);
    const settings = { ...(row.settings ?? {}), externalLock: { by: actor.id, at: new Date().toISOString(), reason: input.reason } };
    await tx.update(project).set({ settings, version: row.version + 1 }).where(eq(project.id, projectId));
    const failed: string[] = [];
    const guestRows = await tx.select({ userId: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.role, 'guest')));
    let held = 0;
    for (const g of guestRows) if (await guests.holdGuest(tx, projectId, g.userId, 'lock', actor.id, input.opId)) held++;
    if (held !== guestRows.length) failed.push(`${guestRows.length - held} Gastzugänge`);
    await emitEvent(tx, {
      scope: { type: 'project', id: projectId },
      workspaceId: p.workspaceId,
      type: 'access.changed',
      actorId: actor.id,
      opId: input.opId,
      meta: { action: 'external-locked', excerpt: input.reason, name: `Gäste: ${before.guests}, Einladungen: ${before.invitations}, Links: ${before.links}, Kalender-Abos: ${before.feeds}` },
    });
    return { ...before, locked: true, complete: failed.length === 0, failed };
  });
  if (!r.replayed) shares.dropLinksLater(linkIds);
  return r;
}

/** Entsperren: ruhende Zugänge der Sperre kommen zurück; ausdrücklich Widerrufenes bleibt beendet */
export async function unlock(actor: SessionUser, projectId: string, opId: string) {
  const p = requireAllowed(await scopeOf(actor), projectId);
  return runOperation<ExternalLockResultDto>({ scope: p.workspaceId, actorId: actor.id, opId, kind: 'external.unlock', request: { projectId } }, 200, async (tx) => {
    const [row] = await tx.select().from(project).where(eq(project.id, projectId)).for('update');
    if (!row) throw notFound();
    if (!row.settings?.externalLock) throw unprocessable('Externe Zugriffe sind nicht gesperrt.');
    const settings = { ...(row.settings ?? {}), externalLock: null };
    await tx.update(project).set({ settings, version: row.version + 1 }).where(eq(project.id, projectId));
    const holds = await tx.select({ userId: guestHold.userId }).from(guestHold).where(and(eq(guestHold.projectId, projectId), eq(guestHold.reason, 'lock')));
    const failed: string[] = [];
    let restored = 0;
    let expired = 0;
    for (const h of holds) {
      if (await guests.restoreGuest(tx, projectId, h.userId, { reason: 'lock' }, actor.id, opId)) restored++;
      else expired++;
    }
    await emitEvent(tx, { scope: { type: 'project', id: projectId }, workspaceId: p.workspaceId, type: 'access.changed', actorId: actor.id, opId, meta: { action: 'external-unlocked', name: `Gastzugänge wieder offen: ${restored}${expired ? `, inzwischen abgelaufen oder beendet: ${expired}` : ''}` } });
    const now = await counts(tx, projectId, p.workspaceId);
    return { ...now, locked: false, complete: failed.length === 0, failed };
  });
}
