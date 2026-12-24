import { and, desc, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { DeletePreviewDto, TrashedProjectDto } from '@werft/contracts';
import { addDays, todayIn } from '@werft/domain';
import { effectiveTrashDays } from '../../platform/limits.js';
import type { SessionUser } from '../../app/context.js';
import { config } from '../../app/config.js';
import { badRequest, forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import * as files from '../../platform/files.js';
import { runOperation } from '../../platform/ops.js';
import { stopProjectTimers } from '../time/service.js';
import * as repo from './repository.js';
import { publicProject } from './service.js';

/**
 * ADR 0125 (Nachprüfung 0.111 U03 Stufe 3): Papierkorb für Projekte. „In den Papierkorb“ archiviert zugleich (nur lesen,
 * Freigaben/Formulare/Regeln/Abo ruhen) und blendet das Projekt für alle aus – nur die Projektleitung sieht es im
 * Papierkorb der Lobby, kann es wiederherstellen, exportieren oder gesondert endgültig löschen. Nach der dokumentierten
 * Aufbewahrung (`WERFT_TRASH_DAYS`) löscht der stündliche Lauf endgültig.
 */
const { project, projectMember, user } = schema;
type Q = Tx | typeof db;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });
const wsScope = (workspaceId: string) => ({ type: 'workspace' as const, id: workspaceId });

export const retentionDays = () => effectiveTrashDays();
export const purgeOn = (trashedAt: Date, days = effectiveTrashDays()) => addDays(todayIn(config.timeZone, trashedAt), days);

/** Papierkorb der Lobby: nur Projekte, die die Person leitet */
export async function trashed(workspaceId: string, userId: string): Promise<TrashedProjectDto[]> {
  const rows = await db
    .select({ p: project, by: user.name })
    .from(projectMember)
    .innerJoin(project, eq(project.id, projectMember.projectId))
    .leftJoin(user, sql`${user.id} = ${project.settings}->'trash'->>'by'`)
    .where(and(eq(projectMember.userId, userId), eq(projectMember.role, 'lead'), eq(project.workspaceId, workspaceId), isNotNull(project.trashedAt)))
    .orderBy(desc(project.trashedAt));
  return rows.map(({ p, by }) => ({ id: p.id, name: p.name, color: p.color, trashedAt: p.trashedAt!.toISOString(), trashedBy: by ?? null, purgeOn: purgeOn(p.trashedAt!), version: p.version }));
}

export async function moveToTrash(actor: SessionUser, projectId: string, input: { opId: string; expectedVersion: number }) {
  const current = await repo.getProject(db, projectId);
  return runOperation<{ trashed: true; purgeOn: string }>({ scope: current!.workspaceId, actorId: actor.id, opId: input.opId, kind: 'project.trash', request: { projectId } }, 200, async (tx) => {
    const row = await repo.getProject(tx, projectId, true);
    if (!row) throw notFound();
    if (row.trashedAt) throw unprocessable('Das Projekt liegt schon im Papierkorb.');
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toProjectDto(row, 'lead'));
    const now = new Date();
    const settings = { ...(row.settings ?? {}), trash: { by: actor.id, archivedBefore: !!row.archivedAt } };
    const [updated] = await tx.update(project).set({ trashedAt: now, archivedAt: row.archivedAt ?? now, settings, version: row.version + 1 }).where(eq(project.id, projectId)).returning();
    if (!row.archivedAt) await stopProjectTimers(tx, row.workspaceId, projectId, actor.id, input.opId);
    await emitEvent(tx, { scope: scopeOf(projectId), workspaceId: row.workspaceId, type: 'project.updated', actorId: actor.id, opId: input.opId, entityId: projectId, payload: publicProject(updated!), meta: { action: 'project-trashed', name: row.name } });
    await emitEvent(tx, { scope: wsScope(row.workspaceId), workspaceId: row.workspaceId, type: 'project.trashed', actorId: actor.id, opId: input.opId, entityId: projectId });
    return { trashed: true as const, purgeOn: purgeOn(now) };
  });
}

export async function restoreFromTrash(actor: SessionUser, projectId: string, opId: string) {
  const current = await repo.getProject(db, projectId);
  return runOperation<{ restored: true; archived: boolean }>({ scope: current!.workspaceId, actorId: actor.id, opId, kind: 'project.untrash', request: { projectId } }, 200, async (tx) => {
    const row = await repo.getProject(tx, projectId, true);
    if (!row) throw notFound();
    if (!row.trashedAt) throw unprocessable('Das Projekt liegt nicht im Papierkorb.');
    const keepArchived = !!row.settings?.trash?.archivedBefore;
    const settings = { ...(row.settings ?? {}), trash: null };
    const [updated] = await tx.update(project).set({ trashedAt: null, archivedAt: keepArchived ? row.archivedAt : null, settings, version: row.version + 1 }).where(eq(project.id, projectId)).returning();
    await emitEvent(tx, { scope: scopeOf(projectId), workspaceId: row.workspaceId, type: 'project.updated', actorId: actor.id, opId, entityId: projectId, payload: publicProject(updated!), meta: { action: 'project-untrashed', name: row.name } });
    await emitEvent(tx, { scope: wsScope(row.workspaceId), workspaceId: row.workspaceId, type: 'project.trashed', actorId: actor.id, opId, entityId: projectId });
    return { restored: true as const, archived: keepArchived };
  });
}

const count = async (q: Q, query: ReturnType<typeof sql>) => Number(((await q.execute(query)) as unknown as { n: number | string }[])[0]?.n ?? 0);

/** Vorschau vor dem endgültigen Löschen: was verloren geht und was gerade noch läuft – rein lesend */
export async function deletePreview(projectId: string): Promise<DeletePreviewDto> {
  const p = (await repo.getProject(db, projectId))!;
  const n = (table: string, extra = '') => count(db, sql.raw(`select count(*)::int as n from "${table}" where project_id = '${projectId}'${extra ? ` and ${extra}` : ''}`));
  const [tasks, pages, filesN, bytes, topics, journal, events, contacts, intake, timeEntries, budgetLines, members, guests, linkGuests, shareLinks, projectLinks, forms, rules, webhooks, openIntake, pendingApprovals, calendarFeeds] = await Promise.all([
    n('task'),
    n('doc_page'),
    n('file'),
    count(db, sql.raw(`select coalesce(sum(size), 0)::bigint as n from file_version where project_id = '${projectId}'`)),
    n('talk_topic'),
    n('journal_entry'),
    n('project_event'),
    n('project_contact'),
    n('intake_item'),
    n('time_entry'),
    n('budget_line'),
    n('project_member', `role <> 'guest'`),
    n('project_member', `role = 'guest' and user_id not in (select user_id from link_guest where project_id = '${projectId}')`),
    n('link_guest'),
    n('share_link', 'revoked_at is null'),
    n('project_link', 'revoked_at is null'),
    n('intake_form', `state = 'open'`),
    n('automation_rule', `state = 'active'`),
    n('project_webhook', 'active'),
    n('intake_item', `state not in ('closed', 'spam')`),
    n('approval', `state = 'pending'`),
    n('calendar_feed'),
  ]);
  return {
    name: p.name,
    trashed: !!p.trashedAt,
    purgeOn: p.trashedAt ? purgeOn(p.trashedAt) : null,
    content: { tasks, pages, files: filesN, bytes, topics, journal, events, contacts, intake, timeEntries, budgetLines },
    people: { members, guests, linkGuests },
    running: { shareLinks, projectLinks, forms, rules, webhooks, openIntake, pendingApprovals, calendarFeeds },
  };
}

export const BLOB_TABLES = ['file_version', 'attachment', 'talk_attachment', 'doc_asset', 'intake_attachment', 'intake_upload', 'file_preview', 'inspection_photo', 'project_plan'] as const;

/**
 * Endgültig löschen – nur aus dem Papierkorb. Entfernt das Projekt samt aller Inhalte (Fremdschlüssel kaskadieren),
 * den Ereignisstrom des Projekts, die Linkgast-Konten seiner Links und den Eintrag in Teams; Dateien im Speicher erst
 * nach dem Commit (nur, was sonst niemand mehr nutzt).
 */
export async function purgeProject(by: { id: string; workspaceId: string; confirmName: string } | null, projectId: string, opId: string) {
  const p = by ? null : await repo.getProject(db, projectId);
  if (!by && !p) throw notFound();
  const workspaceId = by?.workspaceId ?? p!.workspaceId;
  const actorId = by?.id ?? null;
  let keys: string[] = [];
  const r = await runOperation<{ purged: true; name: string }>({ scope: workspaceId, actorId: actorId ?? 'system', opId, kind: 'project.purge', request: { projectId } }, 200, async (tx) => {
    const [row] = await tx.select().from(project).where(and(eq(project.id, projectId), eq(project.workspaceId, workspaceId))).for('update');
    if (!row) throw notFound();
    if (by) {
      // nur die Leitung; für alle anderen bleibt ein Projekt im Papierkorb unbekannt
      const [m] = await tx.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, by.id)));
      if (!m || (row.trashedAt && m.role !== 'lead')) throw notFound();
      if (m.role !== 'lead') throw forbidden('Das darf nur die Projektleitung.');
      if (!row.trashedAt) throw unprocessable('Endgültig löschen geht nur aus dem Papierkorb.');
      // ausdrücklich: den Projektnamen eintippen
      if (by.confirmName.trim() !== row.name.trim()) throw badRequest('Zum endgültigen Löschen den Projektnamen genau eingeben.', { confirmName: ['abweichend'] });
    } else if (!row.trashedAt) throw unprocessable('Endgültig löschen geht nur aus dem Papierkorb.');
    keys = [];
    for (const t of BLOB_TABLES) keys.push(...((await tx.execute(sql.raw(`select storage_key as k from "${t}" where project_id = '${projectId}' and storage_key is not null`))) as unknown as { k: string }[]).map((x) => x.k));
    const linkUsers = ((await tx.execute(sql`select user_id as id from link_guest where project_id = ${projectId}`)) as unknown as { id: string }[]).map((x) => x.id);
    await tx.execute(sql`update team set project_ids = project_ids - ${projectId}::text, version = version + 1 where workspace_id = ${row.workspaceId} and project_ids ? ${projectId}::text`);
    await tx.execute(sql`delete from event where scope_type = 'project' and scope_id = ${projectId}`);
    await tx.delete(project).where(eq(project.id, projectId));
    if (linkUsers.length) await tx.delete(user).where(inArray(user.id, linkUsers));
    await emitEvent(tx, { scope: wsScope(row.workspaceId), workspaceId: row.workspaceId, type: 'project.purged', actorId, opId, entityId: projectId });
    return { purged: true as const, name: row.name };
  });
  if (!r.replayed) await removeBlobs(keys);
  return r;
}

export async function removeBlobs(keys: string[]) {
  for (const k of keys) {
    const used = await Promise.all(BLOB_TABLES.map((t) => count(db, sql.raw(`select count(*)::int as n from "${t}" where storage_key = '${k.replaceAll("'", "''")}'`))));
    if (used.every((x) => x === 0)) await files.remove(k).catch(() => {});
  }
}

/** Stündlich: Projekte nach Ablauf der Aufbewahrung endgültig löschen */
export async function purgeExpiredProjects(days = effectiveTrashDays(), batch = 10): Promise<number> {
  const rows = await db
    .select({ id: project.id })
    .from(project)
    .where(and(isNotNull(project.trashedAt), lt(project.trashedAt, sql`now() - make_interval(days => ${days})`)))
    .limit(batch);
  for (const r of rows) await purgeProject(null, r.id, `trash-expired-${r.id.replaceAll('-', '')}`);
  return rows.length;
}
