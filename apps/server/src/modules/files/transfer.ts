import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { FileTransferPreviewDto, FileTransferResultDto } from '@werft/contracts';
import { AppError, forbidden, notFound, projectArchived, unprocessable } from '../../app/errors.js';
import type { SessionUser } from '../../app/context.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { newReaders, stageOf, type Access } from '../access/service.js';
import { visibleTagIds } from './tags.js';
import { revokeLink } from '../shares/service.js';
import { fileDtos } from './repository.js';

/**
 * 0.145 / ADR 0147 (Ausbau nach der Nachprüfung 0.139.1): Dateien in ein anderes Projekt derselben Arbeitsgruppe
 * verschieben. Identität bleibt (gleiche ID, alle Fassungen, Rückmeldungen samt Markierungen, Vorschauen wandern über
 * ON UPDATE CASCADE mit). Abnahmen und Budget-Belege/-Angebote binden eine Datei an ihr Projekt – solche Dateien werden
 * nicht verschoben. Was im Ziel nicht gilt (Aufgaben-Verknüpfungen, andere Verknüpfungen, Anheftungen, Freigabelinks,
 * Entscheidungsbezüge, abgeleitete Aufgaben, Einbettungen/Links in Seiten), steht in der Vorschau und verlangt die
 * Bestätigung. Gleicher Name im Zielordner: die Datei bekommt einen freien Namen – nie still eine neue Fassung.
 */
const { file, fileVersion, fileComment, fileLink, fileTag, fileTagLink, folder, approval, contentLink, projectPin, shareLink, talkDecision, notification, userRecent, budgetExpense, budgetCommitment, docContent, docPage, project } = schema;
type Q = Tx | typeof db;

export interface FileTransferCtx {
  actor: SessionUser;
  workspaceId: string;
  projectId: string;
  role: string;
  access: Access;
}
interface Target {
  projectId: string;
  workspaceId: string;
  folderId: string | null;
  areaId: string | null;
  /** Zugriff der handelnden Person im Ziel (R156-01: nur dort sichtbare Tags zuordnen) */
  access: Access;
}

function requireSource(ctx: FileTransferCtx) {
  if (ctx.role === 'guest' || stageOf(ctx.access) !== 'edit') throw forbidden('Verschieben braucht das Recht „Bearbeiten“.');
}

async function target(ctx: FileTransferCtx, input: { targetProjectId: string; targetFolderId?: string | null }, q: Q): Promise<Target> {
  if (input.targetProjectId === ctx.projectId) throw unprocessable('Ziel ist dasselbe Projekt – zum Umordnen die Datei in einen Ordner verschieben.', { targetProjectId: ['gleich'] });
  const { requireProject } = await import('../projects/policy.js');
  const r = await requireProject(ctx.actor, input.targetProjectId, 'member', q);
  if (r.project.workspaceId !== ctx.workspaceId) throw notFound();
  if (r.project.archivedAt) throw projectArchived();
  if (r.role === 'guest' || stageOf(r.access) !== 'edit') throw forbidden('Im Zielprojekt brauchst du das Recht „Bearbeiten“.');
  if (!((r.project.settings as { tools?: string[] } | null)?.tools ?? []).includes('files')) throw unprocessable('Im Zielprojekt ist die Ablage nicht zugeschaltet.', { targetProjectId: ['ohne Ablage'] });
  if (!input.targetFolderId) return { projectId: r.project.id, workspaceId: r.project.workspaceId, folderId: null, areaId: null, access: r.access };
  const [f] = await q.select().from(folder).where(and(eq(folder.id, input.targetFolderId), eq(folder.projectId, input.targetProjectId)));
  if (!f || !r.access.sees(f.areaId)) throw unprocessable('Diesen Ordner gibt es im Zielprojekt nicht.', { targetFolderId: ['unbekannt'] });
  return { projectId: r.project.id, workspaceId: r.project.workspaceId, folderId: f.id, areaId: f.areaId, access: r.access };
}

/** Tags im Ziel: alle Namen → ID, und welche davon die handelnde Person dort sieht */
async function targetTags(q: Q, ctx: FileTransferCtx, t: Target) {
  const rows = await q.select({ id: fileTag.id, name: fileTag.name }).from(fileTag).where(eq(fileTag.projectId, t.projectId));
  const seen = await visibleTagIds(q, { projectId: t.projectId, actor: ctx.actor, access: t.access });
  const all = new Map(rows.map((r) => [r.name.toLocaleLowerCase('de'), r.id]));
  return { all, visible: new Set(rows.filter((r) => seen.has(r.id)).map((r) => r.name.toLocaleLowerCase('de'))) };
}

/** freier Name im Zielordner: „Plan.pdf“ → „Plan (2).pdf“ */
function freeName(name: string, taken: Set<string>): string | null {
  if (!taken.has(name.toLocaleLowerCase('de'))) return null;
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 2; n < 1000; n++) {
    const c = `${base} (${n})${ext}`;
    if (!taken.has(c.toLocaleLowerCase('de'))) return c;
  }
  return `${base} (${Date.now()})${ext}`;
}

async function plan(q: Q, ctx: FileTransferCtx, t: Target, fileIds: string[]) {
  const rows = await q
    .select({ f: file, areaId: folder.areaId })
    .from(file)
    .leftJoin(folder, eq(folder.id, file.folderId))
    .where(and(eq(file.projectId, ctx.projectId), inArray(file.id, fileIds)));
  // unbekannt, unsichtbar und gelöscht sehen gleich aus
  for (const id of fileIds) {
    const r = rows.find((x) => x.f.id === id);
    if (!r || r.f.deletedAt || !ctx.access.sees(r.areaId ?? null)) throw notFound('Diese Datei gibt es hier nicht (mehr).');
  }
  const ids = rows.map((r) => r.f.id);
  const nameOf = new Map(rows.map((r) => [r.f.id, r.f.name]));
  const blocked: FileTransferPreviewDto['blocked'] = [];
  for (const a of new Set((await q.select({ id: approval.targetId }).from(approval).where(and(eq(approval.projectId, ctx.projectId), eq(approval.targetKind, 'file'), inArray(approval.targetId, ids)))).map((x) => x.id))) blocked.push({ id: a, name: nameOf.get(a)!, reason: 'approval' });
  for (const a of new Set((await q.select({ id: budgetExpense.receiptFileId }).from(budgetExpense).where(and(eq(budgetExpense.projectId, ctx.projectId), inArray(budgetExpense.receiptFileId, ids)))).map((x) => x.id!))) blocked.push({ id: a, name: nameOf.get(a)!, reason: 'receipt' });
  for (const a of new Set((await q.select({ id: budgetCommitment.fileId }).from(budgetCommitment).where(and(eq(budgetCommitment.projectId, ctx.projectId), inArray(budgetCommitment.fileId, ids)))).map((x) => x.id!))) blocked.push({ id: a, name: nameOf.get(a)!, reason: 'offer' });
  // Namen im Zielordner (bestehende + bereits vergebene der mitwandernden)
  const taken = new Set((await q.select({ name: file.name }).from(file).where(and(eq(file.projectId, t.projectId), t.folderId ? eq(file.folderId, t.folderId) : isNull(file.folderId), isNull(file.deletedAt)))).map((x) => x.name.toLocaleLowerCase('de')));
  const versions = new Map((await q.select({ id: fileVersion.fileId, n: sql<number>`count(*)::int` }).from(fileVersion).where(inArray(fileVersion.fileId, ids)).groupBy(fileVersion.fileId)).map((x) => [x.id, x.n]));
  const comments = await q.select({ fileId: fileComment.fileId, anchor: fileComment.anchor, taskId: fileComment.taskId }).from(fileComment).where(and(inArray(fileComment.fileId, ids), isNull(fileComment.deletedAt)));
  const files = rows
    .sort((a, b) => a.f.name.localeCompare(b.f.name, 'de'))
    .map((r) => {
      const newName = freeName(r.f.name, taken);
      taken.add((newName ?? r.f.name).toLocaleLowerCase('de'));
      return { id: r.f.id, name: r.f.name, newName, versions: versions.get(r.f.id) ?? 1, comments: comments.filter((c) => c.fileId === r.f.id).length };
    });
  const count = async (w: ReturnType<typeof and>, tbl: typeof contentLink | typeof projectPin | typeof shareLink | typeof talkDecision | typeof fileLink) => (await q.select({ n: sql<number>`count(*)::int` }).from(tbl as typeof fileLink).where(w))[0]?.n ?? 0;
  const taskLinks = await count(inArray(fileLink.fileId, ids), fileLink);
  const relations = await count(and(eq(contentLink.projectId, ctx.projectId), or(and(eq(contentLink.aKind, 'file'), inArray(contentLink.aId, ids)), and(eq(contentLink.bKind, 'file'), inArray(contentLink.bId, ids)))), contentLink);
  const pins = await count(and(eq(projectPin.projectId, ctx.projectId), eq(projectPin.kind, 'file'), inArray(projectPin.targetId, ids)), projectPin);
  const shares = await q.select({ id: shareLink.id }).from(shareLink).where(and(eq(shareLink.projectId, ctx.projectId), eq(shareLink.kind, 'file'), inArray(shareLink.targetId, ids), isNull(shareLink.revokedAt)));
  const talkRefs = await count(and(eq(talkDecision.refKind, 'file'), inArray(talkDecision.refId, ids)), talkDecision);
  const derivedTasks = comments.filter((c) => !!c.taskId).length;
  // Seiten des Quellprojekts, die eine dieser Dateien einbetten oder verlinken (Inhalt nennt ihre ID)
  const pages = ids.length
    ? ((await q
        .select({ n: sql<number>`count(distinct ${docContent.pageId})::int` })
        .from(docContent)
        .innerJoin(docPage, eq(docPage.id, docContent.pageId))
        .where(and(eq(docContent.projectId, ctx.projectId), isNull(docPage.archivedAt), or(...ids.map((id) => sql`${docContent.html} like ${`%${id}%`}`)))))[0]?.n ?? 0)
    : 0;
  // 0.152: Tags – gleichnamige im Ziel werden zugeordnet (sichtbar gemacht), fehlende angelegt
  const srcTags = ids.length
    ? await q
        .selectDistinct({ name: fileTag.name })
        .from(fileTagLink)
        .innerJoin(fileTag, eq(fileTag.id, fileTagLink.tagId))
        .where(inArray(fileTagLink.fileId, ids))
    : [];
  // R156-01: gleichnamige Tags im Ziel nur zuordnen, wenn ich sie dort sehe; sonst nicht mitnehmen (nie sichtbar machen)
  const tv = await targetTags(q, ctx, t);
  const tagNames = srcTags.map((x) => x.name).sort((a, b) => a.localeCompare(b, 'de'));
  const key = (n: string) => n.toLocaleLowerCase('de');
  const tags = {
    mapped: tagNames.filter((n) => tv.visible.has(key(n))),
    created: tagNames.filter((n) => !tv.all.has(key(n))),
    ...(tagNames.some((n) => tv.all.has(key(n)) && !tv.visible.has(key(n))) ? { notCarried: tagNames.filter((n) => tv.all.has(key(n)) && !tv.visible.has(key(n))) } : {}),
  };
  const newReaderIds = await newReaders(q, ctx.projectId, rows.map((r) => r.areaId ?? null), t.projectId, t.areaId);
  const preview: FileTransferPreviewDto = {
    files,
    blocked,
    planKey: '',
    wider: newReaderIds.length > 0,
    newReaders: newReaderIds.length,
    carried: { files: ids.length, versions: [...versions.values()].reduce((a, b) => a + b, 0), comments: comments.length, marks: comments.filter((c) => !!c.anchor).length },
    lost: { taskLinks, relations, pins, shares: shares.length, talkRefs, derivedTasks, pages },
    confirmLoss: false,
    ...(tagNames.length ? { tags } : {}),
  };
  preview.confirmLoss = Object.values(preview.lost).some((n) => n > 0);
  preview.planKey = createHash('sha256').update(JSON.stringify({ ...preview, planKey: '', readers: newReaderIds })).digest('hex').slice(0, 32);
  return { preview, ids, shares: shares.map((s) => s.id), areaOf: new Map(rows.map((r) => [r.f.id, r.areaId ?? null])) };
}

export async function previewFiles(ctx: FileTransferCtx, input: { fileIds: string[]; targetProjectId: string; targetFolderId?: string | null }): Promise<FileTransferPreviewDto> {
  requireSource(ctx);
  const t = await target(ctx, input, db);
  return (await plan(db, ctx, t, input.fileIds)).preview;
}

export async function transferFiles(ctx: FileTransferCtx, input: { opId: string; fileIds: string[]; targetProjectId: string; targetFolderId?: string | null; allowWider?: boolean; allowLoss?: boolean; expectedPlan?: string }) {
  requireSource(ctx);
  const { opId, ...request } = input;
  return runOperation<FileTransferResultDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.transfer', request }, 200, async (tx) => {
    const t = await target(ctx, input, tx);
    // Sperrreihenfolge: Projekt (Quelle), dann Dateien
    await tx.select({ id: project.id }).from(project).where(eq(project.id, ctx.projectId)).for('update');
    await tx.select({ id: file.id }).from(file).where(and(eq(file.projectId, ctx.projectId), inArray(file.id, input.fileIds))).for('update');
    const p = await plan(tx, ctx, t, input.fileIds);
    if (input.expectedPlan && input.expectedPlan !== p.preview.planKey) throw new AppError(409, 'plan_changed', 'Seit der Vorschau hat sich etwas geändert – bitte die neue Vorschau prüfen.', { current: p.preview });
    if (p.preview.blocked.length) throw unprocessable('Nicht alle Dateien lassen sich verschieben – siehe Vorschau.', { fileIds: p.preview.blocked.map((b) => `${b.name}: ${b.reason}`) });
    if (p.preview.confirmLoss && !input.allowLoss) throw unprocessable('Einiges funktioniert im Ziel nicht mehr (siehe Vorschau). Bitte ausdrücklich bestätigen.', { allowLoss: ['bestätigen'] });
    if (p.preview.wider && !input.allowWider) throw unprocessable(`Im Ziel sehen ${p.preview.newReaders === 1 ? 'eine weitere Person' : `${p.preview.newReaders} weitere Personen`} diese Dateien. Bitte ausdrücklich bestätigen.`, { allowWider: ['bestätigen'] });
    const ids = p.ids;
    // 1. Was im Ziel nicht gilt, vorher lösen
    for (const id of p.shares) await revokeLink(tx, ctx.actor.id, id, opId);
    await tx.delete(fileLink).where(inArray(fileLink.fileId, ids));
    await tx.delete(contentLink).where(and(eq(contentLink.projectId, ctx.projectId), or(and(eq(contentLink.aKind, 'file'), inArray(contentLink.aId, ids)), and(eq(contentLink.bKind, 'file'), inArray(contentLink.bId, ids)))));
    await tx.delete(projectPin).where(and(eq(projectPin.projectId, ctx.projectId), eq(projectPin.kind, 'file'), inArray(projectPin.targetId, ids)));
    await tx.delete(notification).where(inArray(notification.fileId, ids));
    await tx.delete(userRecent).where(and(eq(userRecent.kind, 'file'), inArray(userRecent.targetId, ids)));
    await tx.update(fileComment).set({ taskId: null, taskAssigned: false }).where(inArray(fileComment.fileId, ids));
    // Tags merken (Name je Datei) und lösen – sie gehören zum Quellprojekt
    const carriedTags = await tx
      .select({ fileId: fileTagLink.fileId, name: fileTag.name, color: fileTag.color })
      .from(fileTagLink)
      .innerJoin(fileTag, eq(fileTag.id, fileTagLink.tagId))
      .where(inArray(fileTagLink.fileId, ids));
    await tx.delete(fileTagLink).where(inArray(fileTagLink.fileId, ids));
    // 2. Verschieben: Datei (Fassungen, Rückmeldungen, Lesestand folgen per Kaskade), Vorschau-PDFs nachführen, freie Namen
    for (const f of p.preview.files) {
      await tx.update(file).set({ projectId: t.projectId, workspaceId: t.workspaceId, folderId: t.folderId, name: f.newName ?? f.name, version: sql`${file.version} + 1`, updatedAt: new Date() }).where(eq(file.id, f.id));
    }
    await tx.update(fileComment).set({ workspaceId: t.workspaceId }).where(inArray(fileComment.fileId, ids));
    // Tags im Ziel: gleichnamige zuordnen, fehlende anlegen (wie in der Vorschau genannt)
    if (carriedTags.length) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'filetags:' + t.projectId}))`);
      const tv = await targetTags(tx, ctx, t);
      const byName = new Map([...tv.visible].map((k) => [k, tv.all.get(k)!]));
      for (const c of carriedTags) {
        const key = c.name.toLocaleLowerCase('de');
        if (tv.all.has(key) && !tv.visible.has(key)) continue; // R156-01: nicht sichtbar → nicht mitnehmen
        if (!byName.has(key)) {
          const [n] = await tx.insert(fileTag).values({ workspaceId: t.workspaceId, projectId: t.projectId, name: c.name, color: c.color, createdBy: ctx.actor.id }).returning({ id: fileTag.id });
          byName.set(key, n!.id);
        }
      }
      const links = carriedTags.filter((c) => byName.has(c.name.toLocaleLowerCase('de'))).map((c) => ({ projectId: t.projectId, fileId: c.fileId, tagId: byName.get(c.name.toLocaleLowerCase('de'))! }));
      if (links.length) await tx.insert(fileTagLink).values(links).onConflictDoNothing();
    }
    await tx.execute(sql`update file_preview set project_id = ${t.projectId} where version_id in (select id from file_version where file_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}))`);
    // 3. Beide Projekte: Quelle entfernt, Ziel bekommt die Dateien; Verlauf nennt nur die Anzahl (Insel)
    for (const id of ids) {
      await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'file.removed', actorId: ctx.actor.id, opId, entityId: id, area: p.areaOf.get(id) ?? null, payload: { id }, ...(id === ids[0] ? { meta: { action: 'files-moved-out', name: String(ids.length) } } : {}) });
    }
    const dtos = await fileDtos(tx, await tx.select().from(file).where(inArray(file.id, ids)));
    for (const [i, d] of dtos.entries()) await emitEvent(tx, { scope: { type: 'project', id: t.projectId }, workspaceId: t.workspaceId, type: 'file.changed', actorId: ctx.actor.id, opId, entityId: d.id, area: t.areaId, payload: d, ...(i === 0 ? { meta: { action: 'files-moved-in', name: String(ids.length) } } : {}) });
    await tx.update(project).set({ lastActivityAt: new Date() }).where(inArray(project.id, [ctx.projectId, t.projectId]));
    return { moved: ids.length };
  });
}
