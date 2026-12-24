import * as projectLinks from '../projectlinks/service.js';
import { and, eq, sql } from 'drizzle-orm';
import type { CreateProjectInput, ProjectDto, ProjectMemberDto, ProjectSnapshotDto, UpdateProjectInput, MemberProfile } from '@werft/contracts';
import { keyBetween, type ProjectRole, normalizeMemberTools } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { forbidden, notFound, projectArchived, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, lastSeq, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import * as tasks from '../tasks/repository.js';
import { initProjectStructure, unassignFromOpenTasks } from '../tasks/service.js';
import { membership as workspaceMembership } from '../workspaces/repository.js';
import * as repo from './repository.js';
import { areas as areasOf } from '../areas/service.js';
import { visibleFields } from '../fields/repository.js';
import type { Access } from '../access/service.js';
import { stopProjectTimers } from '../time/service.js';
import { createHash } from 'node:crypto';
import { isProjectPhotoUrl } from '@werft/contracts';
import { validateImage } from '../administration/service.js';

const { project, projectMember } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

export async function memberAvatar(workspaceId: string, projectId: string, userId: string) {
  const image = await repo.memberImage(db, workspaceId, projectId, userId);
  const match = image?.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+=*)$/);
  if (!match) throw notFound();
  return { mime: match[1]!, bytes: Buffer.from(match[2]!, 'base64') };
}

/** Schlichter Projekteinstieg (Briefing, Ablauf A): nur der Name; Liste und Status entstehen unsichtbar mit. */
export async function createProject(actor: SessionUser, workspaceId: string, input: CreateProjectInput) {
  const { opId, ...request } = input;
  return runOperation<ProjectDto>({ scope: workspaceId, actorId: actor.id, opId, kind: 'project.create', request }, 201, async (tx) => {
    const key = await repo.newProjectKey(tx, workspaceId, input.name);
    const [row] = await tx.insert(project).values({ workspaceId, name: input.name, key, color: input.color ?? null, createdBy: actor.id }).returning();
    await tx.insert(projectMember).values({ workspaceId, projectId: row!.id, userId: actor.id, role: 'lead' });
    await initProjectStructure(tx, workspaceId, row!.id);
    const dto = repo.toProjectDto(row!, 'lead');
    await emitEvent(tx, { scope: scopeOf(row!.id), workspaceId, type: 'project.updated', actorId: actor.id, opId, entityId: row!.id, payload: publicProject(row!) });
    await notifyMeChanged(tx, actor.id);
    return dto;
  });
}

/** Ereignis-Payload ohne persönliche Rolle */
export function publicProject(row: typeof project.$inferSelect) {
  return { id: row.id, name: row.name, key: row.key, color: row.color, archived: !!row.archivedAt, version: row.version, ...repo.projectSettings(row) };
}

async function notifyMembers(tx: Tx, projectId: string) {
  for (const m of await tx.select({ userId: projectMember.userId }).from(projectMember).where(eq(projectMember.projectId, projectId))) {
    await notifyMeChanged(tx, m.userId);
  }
}

export async function updateProject(actor: SessionUser, projectId: string, role: ProjectRole, input: UpdateProjectInput) {
  const { opId, ...request } = input;
  const current = await repo.getProject(db, projectId);
  return runOperation<ProjectDto>({ scope: current!.workspaceId, actorId: actor.id, opId, kind: 'project.update', request: { projectId, ...request } }, 200, async (tx) => {
    const row = await repo.getProject(tx, projectId, true);
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toProjectDto(row, role));
    const p = input.patch;
    // ADR 0122: archiviert = nur lesen – solange archiviert, ist nur das Wiederherstellen erlaubt
    if (row.archivedAt && (p.archived !== false || Object.keys(p).some((k) => k !== 'archived'))) throw projectArchived();
    // P9: Werkzeuge, Startseite, Status – Ausblenden entfernt keine Daten (angeheftete Aufgaben bleiben angeheftet)
    const settings = { ...(row.settings ?? {}) };
    // W07: Bestandsprojekte – vor der ersten Änderung an Werkzeugen/Startseite die bisher sichtbare Reihenfolge festhalten
    if ((p.tools !== undefined || p.home !== undefined || p.order !== undefined) && !settings.order) settings.order = repo.projectSettings(row).order;
    const homeBefore = repo.projectSettings(row).home;
    if (p.tools !== undefined) settings.tools = [...new Set(p.tools)];
    if (p.home !== undefined) settings.home = p.home;
    if (settings.home && settings.home !== 'tasks' && !(settings.tools ?? []).includes(settings.home)) {
      if (p.home === settings.home) throw unprocessable('Dieses Werkzeug ist nicht zugeschaltet.');
      // W07: die Startseite nicht still ausblenden – erst eine andere zulässige Startseite wählen
      if (p.tools !== undefined && settings.home === homeBefore) throw unprocessable('Dieses Werkzeug ist die Startseite. Bitte zuerst eine andere Startseite wählen.', { home: ['startseite'] });
      settings.home = 'tasks';
    }
    if (p.order !== undefined) settings.order = [...new Set(p.order)];
    if (p.generalAreaHidden !== undefined) settings.generalAreaHidden = p.generalAreaHidden;
    if (p.generalAreaPosition !== undefined) {
      if (p.generalAreaPosition !== null) {
        try { keyBetween(p.generalAreaPosition, null); }
        catch { throw unprocessable('Ungültige Position für Allgemein.'); }
      }
      settings.generalAreaPosition = p.generalAreaPosition;
    }
    if (p.tools !== undefined && settings.order) {
      // Neu Zugeschaltetes hinten anfügen, Ausgeblendetes aus der Reihenfolge nehmen
      settings.order = repo.toolOrder(settings.order, repo.projectSettings({ ...row, settings }).tools, 'tasks');
    }
    if (p.display !== undefined) settings.display = p.display;
    if (p.purpose !== undefined) settings.purpose = p.purpose || null;
    if (p.dataNotice !== undefined) settings.dataNotice = p.dataNotice || null;
    if (p.site !== undefined) settings.site = p.site;
    if (p.overviewBlocks !== undefined) settings.overviewBlocks = p.overviewBlocks ? [...new Set(p.overviewBlocks)] : null;
    if (p.overviewWidgets !== undefined) settings.overviewWidgets = p.overviewWidgets;
    if (p.overviewCards !== undefined) settings.overviewCards = p.overviewCards ? [...new Set(p.overviewCards)] : null;
    if (p.template !== undefined) settings.template = p.template;
    if (p.sharing !== undefined) settings.sharing = p.sharing;
    if (p.commentTaskReply !== undefined) {
      if (p.commentTaskReply === null) delete settings.commentTaskReply;
      else settings.commentTaskReply = p.commentTaskReply;
    }
    let key = row.key;
    if (p.key !== undefined && p.key !== row.key) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'project-key:' + row.workspaceId}))`);
      const own = new Set([row.key, ...(settings.formerKeys ?? [])]);
      const taken = await repo.takenKeys(tx, row.workspaceId, row.id);
      if (taken.has(p.key)) throw unprocessable('Dieses Kürzel gibt es im Workspace schon.', { key: ['vergeben'] });
      // Das alte Kürzel bleibt als Verweis gültig (höchstens zehn frühere)
      settings.formerKeys = [...own].filter((k) => k !== p.key).slice(-10);
      key = p.key;
    }
    if (p.phase !== undefined) settings.phase = p.phase;
    if (p.startDate !== undefined) settings.startDate = p.startDate;
    if (p.endDate !== undefined) settings.endDate = p.endDate;
    if (settings.startDate && settings.endDate && settings.endDate < settings.startDate) throw unprocessable('Das Ende liegt vor dem Beginn.');
    if (p.health !== undefined) settings.health = p.health ? { kind: p.health.kind, note: p.health.note || null, by: actor.id, at: new Date().toISOString(), ...(await statusImage(tx, projectId, settings.health ?? null, p.health)) } : (await tx.delete(schema.projectStatusImage).where(eq(schema.projectStatusImage.projectId, projectId)), null);
    const [updated] = await tx
      .update(project)
      .set({
        name: p.name ?? row.name,
        key,
        color: p.color !== undefined ? p.color : row.color,
        archivedAt: p.archived === undefined ? row.archivedAt : p.archived ? (row.archivedAt ?? new Date()) : null,
        settings,
        version: row.version + 1,
      })
      .where(eq(project.id, projectId))
      .returning();
    // ADR 0122: beim Archivieren laufende Timer beenden (Zeit bis jetzt bleibt als Entwurf erhalten)
    if (p.archived && !row.archivedAt) await stopProjectTimers(tx, row.workspaceId, projectId, actor.id, opId);
    // W1 (ADR 0070): Zuschalten/Ausblenden eines Werkzeugs steht im Verlauf (bewusst und nachvollziehbar)
    const toolsBefore = repo.projectSettings(row).tools, toolsAfter = repo.projectSettings(updated!).tools;
    const toolOn = toolsAfter.find((x) => !toolsBefore.includes(x)), toolOff = toolsBefore.find((x) => !toolsAfter.includes(x));
    const meta = p.archived !== undefined && !!p.archived !== !!row.archivedAt
      ? p.archived
        ? { action: 'project-archived' as const, name: updated!.name }
        : { action: 'project-restored' as const, name: updated!.name }
      : p.health
      ? { action: 'health' as const, name: p.health.kind, excerpt: p.health.note ? p.health.note.slice(0, 280) : undefined }
      : p.phase !== undefined && p.phase !== (row.settings?.phase ?? 'active')
        ? { action: 'phase' as const, name: p.phase }
        : toolOn
          ? { action: 'tool-on' as const, name: toolOn }
          : toolOff
            ? { action: 'tool-off' as const, name: toolOff }
            : null;
    await emitEvent(tx, { scope: scopeOf(projectId), workspaceId: row.workspaceId, type: 'project.updated', actorId: actor.id, opId, entityId: projectId, payload: publicProject(updated!), meta });
    // Abnahme 0.63: „Teilen per Link → Aus“ lässt auch bestehende Linkgast-Zugänge ruhen; Wiedereinschalten holt nur
    // Zugänge gültiger Links zurück (gleiche Mechanik wie Ablauf/Notfallsperre: guest_hold)
    const sharingBefore = repo.projectSettings(row).sharing;
    const sharingAfter = repo.projectSettings(updated!).sharing;
    // B02: auch erneutes Speichern von „Aus“ lässt (Alt-)Linkgäste ruhen – idempotent
    if ((sharingBefore !== sharingAfter && (sharingBefore === 'off' || sharingAfter === 'off')) || (p.sharing === 'off' && sharingAfter === 'off')) {
      const n = sharingAfter === 'off' ? await projectLinks.pauseLinkGuests(tx, projectId, actor.id, opId) : await projectLinks.resumeLinkGuests(tx, projectId, actor.id, opId);
      if (sharingBefore !== sharingAfter || n > 0)
        await emitEvent(tx, { scope: scopeOf(projectId), workspaceId: row.workspaceId, type: 'access.changed', actorId: actor.id, opId, meta: { action: sharingAfter === 'off' ? 'project-links-paused' : 'project-links-resumed', name: String(n) } });
    }
    await notifyMembers(tx, projectId);
    return repo.toProjectDto(updated!, role);
  });
}

/** Stand zum Erstladen: Struktur und Cursor in einer Transaktion (Leitlinie, Seite 8) */
export async function snapshot(projectId: string, role: ProjectRole, access?: Access): Promise<ProjectSnapshotDto> {
  return db.transaction(
    async (tx) => {
      const row = (await repo.getProject(tx, projectId))!;
      // Zugriffsbereich (P15): nur sichtbare Bereiche, Listen und deren Abschnitte
      const lists = await tasks.listsWithCounts(tx, projectId, access);
      const listIds = new Set(lists.map((l) => l.id));
      return {
        project: repo.toProjectDto(row, role, access),
        areas: await areasOf(tx, projectId, access),
        lists,
        sections: (await tasks.sections(tx, projectId)).filter((s) => listIds.has(s.listId)),
        labels: await tasks.labels(tx, projectId),
        fields: await visibleFields(tx, projectId, listIds, access),
        statuses: (await tasks.statuses(tx, projectId)).filter(s => !s.listId || listIds.has(s.listId)),
        // Gäste sehen Namen, keine Adressen
        members: (await repo.listMembers(tx, projectId)).map((m) => (role === 'guest' ? { ...m, email: '' } : m)),
        formerMembers: await repo.formerMembers(tx, projectId),
        cursor: await lastSeq(tx, scopeOf(projectId)),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

/* ---------- Projektmitglieder ---------- */

async function leadsAfter(tx: Tx, projectId: string, change: { userId: string; role?: ProjectRole; removed?: boolean }) {
  const all = await tx.select({ userId: projectMember.userId, role: projectMember.role }).from(projectMember).where(eq(projectMember.projectId, projectId));
  return all.filter((m) => (m.userId === change.userId ? !change.removed && (change.role ?? m.role) === 'lead' : m.role === 'lead')).length;
}

export async function addMember(actor: SessionUser, workspaceId: string, projectId: string, input: { opId: string; userId: string; role: ProjectRole }) {
  const { opId, ...request } = input;
  return runOperation<ProjectMemberDto>({ scope: workspaceId, actorId: actor.id, opId, kind: 'project.member.add', request: { projectId, ...request } }, 201, async (tx) => {
    if (!(await repo.getProject(tx, projectId, true))) throw notFound();
    const wm = await workspaceMembership(tx, workspaceId, input.userId);
    // Nur aktive Mitglieder desselben Workspaces; Gäste kommen über Freigaben (Stufe 2)
    if (!wm || wm.suspended) throw unprocessable('Diese Person ist nicht Mitglied des Workspaces.', { userId: ['kein Workspace-Mitglied'] });
    if (wm.role === 'guest') throw unprocessable('Gäste lädst du über „Gast einladen …“ ein.', { userId: ['Gast'] });
    if (await repo.membership(tx, projectId, input.userId)) throw unprocessable('Diese Person ist bereits im Projekt.');
    await tx.insert(projectMember).values({ workspaceId, projectId, userId: input.userId, role: input.role });
    const dto = (await repo.getMemberDto(tx, projectId, input.userId))!;
    await emitEvent(tx, { scope: scopeOf(projectId), workspaceId, type: 'project.member.changed', actorId: actor.id, opId, entityId: input.userId, payload: dto });
    await notifyMeChanged(tx, input.userId);
    return dto;
  });
}

export async function updateMember(
  actor: SessionUser,
  workspaceId: string,
  projectId: string,
  userId: string,
  input: { opId: string; expectedVersion: number; patch: { role?: ProjectRole; profile?: MemberProfile | null } },
) {
  const { opId, ...request } = input;
  return runOperation<ProjectMemberDto>({ scope: workspaceId, actorId: actor.id, opId, kind: 'project.member.update', request: { projectId, userId, ...request } }, 200, async (tx) => {
    if (!(await repo.getProject(tx, projectId, true))) throw notFound();
    const m = await repo.membership(tx, projectId, userId);
    if (!m) throw notFound('Diese Person ist nicht im Projekt.');
    if (m.version !== input.expectedVersion) throw versionConflict(await repo.getMemberDto(tx, projectId, userId));
    if ((await leadsAfter(tx, projectId, { userId, role: input.patch.role })) === 0) throw unprocessable('Ein Projekt braucht mindestens eine Projektleitung.');
    // Aus Gast wird Mitglied (P15) nur, wer im Workspace kein Gast mehr ist; Freigaben entfallen dann
    const fromGuest = m.role === 'guest' && input.patch.role && input.patch.role !== 'guest';
    if (fromGuest && (await workspaceMembership(tx, workspaceId, userId))?.role === 'guest') {
      throw unprocessable('Diese Person ist Gast im Workspace – erst dort zum Mitglied machen.', { role: ['Gast'] });
    }
    const role = input.patch.role ?? m.role;
    // ADR 0063: Zugangsprofil nur für Mitglieder; Leitung und Wechsel der Rolle setzen es zurück
    const profile = input.patch.profile;
    if (profile && role !== 'member') throw unprocessable('Ein Zugangsprofil gibt es nur für Mitglieder.', { profile: ['nur Mitglieder'] });
    const reset = fromGuest || (input.patch.role !== undefined && input.patch.role !== m.role) || profile === null;
    const limits = profile
      ? { guestAccess: profile.access === 'edit' ? null : profile.access, guestOnlyAssigned: profile.onlyAssigned, scopeCreated: profile.onlyAssigned && profile.ownCreated, scopeMaterial: profile.material, scopeIntake: profile.intake === 'assigned' ? ('assigned' as const) : null, guestTools: normalizeMemberTools(profile.tools) }
      : reset && role !== 'guest'
        ? { guestAccess: null, guestOnlyAssigned: false, scopeCreated: false, scopeMaterial: true, scopeIntake: null, guestTools: null }
        : {};
    await tx
      .update(projectMember)
      .set({ role, version: m.version + 1, ...(fromGuest ? { guestWhole: false } : {}), ...limits })
      .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));
    if (fromGuest) await tx.delete(schema.projectGrant).where(and(eq(schema.projectGrant.projectId, projectId), eq(schema.projectGrant.userId, userId)));
    const dto = (await repo.getMemberDto(tx, projectId, userId))!;
    await emitEvent(tx, { scope: scopeOf(projectId), workspaceId, type: 'project.member.changed', actorId: actor.id, opId, entityId: userId, payload: dto });
    if (!fromGuest && (profile !== undefined || Object.keys(limits).length)) await emitEvent(tx, { scope: scopeOf(projectId), workspaceId, type: 'access.changed', actorId: actor.id, opId });
    if (fromGuest) await emitEvent(tx, { scope: scopeOf(projectId), workspaceId, type: 'access.changed', actorId: actor.id, opId });
    await notifyMeChanged(tx, userId);
    return dto;
  });
}

export async function removeMember(actor: SessionUser, workspaceId: string, projectId: string, userId: string, actorRole: ProjectRole, opId: string) {
  if (userId !== actor.id && actorRole !== 'lead') throw forbidden('Mitglieder entfernen darf nur die Projektleitung.');
  return runOperation<{ removed: true }>({ scope: workspaceId, actorId: actor.id, opId, kind: 'project.member.remove', request: { projectId, userId } }, 200, async (tx) => {
    if (!(await repo.getProject(tx, projectId, true))) throw notFound();
    if (!(await repo.membership(tx, projectId, userId))) throw notFound('Diese Person ist nicht im Projekt.');
    if ((await leadsAfter(tx, projectId, { userId, removed: true })) === 0) throw unprocessable('Ein Projekt braucht mindestens eine Projektleitung.');
    await unassignFromOpenTasks(tx, { actor, workspaceId, projectId }, userId, opId);
    // P21: Name bleibt als Schnappschuss (Kommentare, Beiträge, Verlauf) – ohne E-Mail-Adresse
    const [who] = await tx.select({ name: schema.user.name, role: projectMember.role }).from(projectMember).innerJoin(schema.user, eq(schema.user.id, projectMember.userId)).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));
    if (who) {
      await tx
        .insert(schema.formerMember)
        .values({ projectId, userId, name: who.name, guest: who.role === 'guest' })
        .onConflictDoUpdate({ target: [schema.formerMember.projectId, schema.formerMember.userId], set: { name: who.name, guest: who.role === 'guest', leftAt: new Date() } });
    }
    await tx.delete(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));
    await emitEvent(tx, { scope: scopeOf(projectId), workspaceId, type: 'project.member.removed', actorId: actor.id, opId, entityId: userId });
    await notifyMeChanged(tx, userId);
    return { removed: true as const };
  });
}

/** ADR 0122: persönlicher Favorit – nur die eigene Lobby, auch in archivierten Projekten und für Gäste */
export async function setFavorite(actor: SessionUser, workspaceId: string, projectId: string, input: { opId: string; on: boolean }) {
  return runOperation<{ on: boolean }>({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: 'project.favorite', request: { projectId, on: input.on } }, 200, async (tx) => {
    if (input.on) await tx.insert(schema.projectFavorite).values({ userId: actor.id, projectId }).onConflictDoNothing();
    else await tx.delete(schema.projectFavorite).where(and(eq(schema.projectFavorite.userId, actor.id), eq(schema.projectFavorite.projectId, projectId)));
    return { on: input.on };
  });
}

/**
 * 0.322 (ADR 0322): Bild zum Projektstand. Foto der Bibliothek als URL; eigenes Bild (geprüftes PNG/JPEG/WebP, höchstens
 * 240 KB) in `project_status_image`, im Status nur `upload:<tag>`. `image` fehlt = bisheriges Bild bleibt.
 */
async function statusImage(tx: Tx, projectId: string, prev: { image?: string | null; imageFocus?: number; imageFocusX?: number } | null, h: { image?: string | null; imageFocus?: number; imageFocusX?: number }) {
  let image = prev?.image ?? null;
  if (h.image !== undefined) {
    if (h.image && !isProjectPhotoUrl(h.image)) {
      validateImage(h.image, 240_000);
      const [head, data] = h.image.split(',');
      const bytes = Buffer.from(data!, 'base64');
      const tag = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
      const type = head!.slice(5, head!.indexOf(';'));
      await tx.insert(schema.projectStatusImage).values({ projectId, type, bytes, tag }).onConflictDoUpdate({ target: schema.projectStatusImage.projectId, set: { type, bytes, tag, updatedAt: new Date() } });
      image = `upload:${tag}`;
    } else {
      await tx.delete(schema.projectStatusImage).where(eq(schema.projectStatusImage.projectId, projectId));
      image = h.image;
    }
  }
  return { image, imageFocus: h.imageFocus ?? prev?.imageFocus ?? 50, imageFocusX: h.imageFocusX ?? prev?.imageFocusX ?? 50 };
}
