import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FileTagDto, FileTagsResultDto, FileViewState } from '@werft/contracts';
import { FILE_TAG_MAX } from '@werft/contracts';
import { AppError, forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { areaCondition, type Access } from '../access/service.js';
import type { ProjectCtx as BaseCtx } from '../tasks/service.js';
import { fileDtos, tagIdsOf } from './repository.js';

const conflict = (message: string, details?: Record<string, unknown>) => new AppError(422, 'unprocessable', message, details);

/**
 * 0.152 (ADR 0154): Tags an Dateien und gespeicherte Datei-Ansichten.
 * - Zuweisen/Entfernen: wer Dateien bearbeiten darf (auch Gäste mit „Bearbeiten“), nur an sichtbaren Dateien.
 * - Anlegen: Mitglieder und Leitung (keine Gäste). Umbenennen, Farbe, Pflegen, Zusammenführen, Löschen: Projektleitung.
 * - Sichtbar ist ein Begriff, wenn er gepflegt (`curated`) ist, von mir stammt, noch nirgends hängt oder an einer für
 *   mich sichtbaren Datei hängt. Zähler zählen nur Sichtbares – kein Begriff aus ausschließlich verborgenen Inhalten wird verraten.
 */
type ProjectCtx = BaseCtx & { role: string; access: Access };
type Q = Tx | typeof db;
const { file, folder, fileTag, fileTagLink, fileView } = schema;
const fileArea = sql`(select ${folder.areaId} from ${folder} where ${folder.id} = ${file.folderId})`;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

async function emitTags(tx: Tx, ctx: ProjectCtx, opId: string) {
  // Nur Invalidierung (keine Namen im Strom – Sichtbarkeit je Person entscheidet die Abfrage)
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'tags.changed', actorId: ctx.actor.id, opId, entityId: ctx.projectId, payload: {} });
}

/**
 * 0.156.1 (R156-01): EINE Sichtregel für alle Tag-Wege (Liste, Anlagekonflikt, Zuweisung, Transfer). Sichtbar ist ein
 * Begriff, wenn er gepflegt ist, von mir stammt, noch nirgends hängt oder an einer für mich sichtbaren Datei hängt.
 */
type Viewer = { projectId: string; actor: { id: string }; access: Access };
async function tagView(q: Q, v: Viewer) {
  const visible = and(eq(file.projectId, v.projectId), isNull(file.deletedAt), areaCondition(v.access, fileArea));
  const counts = await q
    .select({ tagId: fileTagLink.tagId, n: sql<number>`count(*)::int` })
    .from(fileTagLink)
    .innerJoin(file, eq(file.id, fileTagLink.fileId))
    .where(and(eq(fileTagLink.projectId, v.projectId), visible))
    .groupBy(fileTagLink.tagId);
  const byTag = new Map(counts.map((c) => [c.tagId, c.n]));
  // überhaupt benutzt? Ein unbenutzter Begriff verrät nichts und bleibt für alle wählbar
  const used = new Set((await q.selectDistinct({ tagId: fileTagLink.tagId }).from(fileTagLink).where(eq(fileTagLink.projectId, v.projectId))).map((r) => r.tagId));
  const rows = await q.select().from(fileTag).where(eq(fileTag.projectId, v.projectId)).orderBy(sql`${fileTag.name} collate "werft_natural"`, asc(fileTag.id));
  const seen = rows.filter((r) => r.curated || r.createdBy === v.actor.id || byTag.has(r.id) || !used.has(r.id));
  return { rows: seen, byTag, ids: new Set(seen.map((r) => r.id)) };
}

/** IDs der Tags, die die Person sieht (auch für den Transfer ins Zielprojekt) */
export async function visibleTagIds(q: Q, v: Viewer): Promise<Set<string>> {
  return (await tagView(q, v)).ids;
}

export async function listTags(q: Q, ctx: ProjectCtx): Promise<FileTagDto[]> {
  const { rows, byTag } = await tagView(q, ctx);
  return rows.map((r) => ({ id: r.id, name: r.name, color: r.color, curated: r.curated, n: byTag.get(r.id) ?? 0, version: r.version }));
}

const dto = (r: typeof fileTag.$inferSelect, n = 0): FileTagDto => ({ id: r.id, name: r.name, color: r.color, curated: r.curated, n, version: r.version });

async function sameName(tx: Tx, projectId: string, name: string, except?: string) {
  const [r] = await tx
    .select()
    .from(fileTag)
    .where(and(eq(fileTag.projectId, projectId), sql`lower(${fileTag.name}) = lower(${name})`, except ? sql`${fileTag.id} <> ${except}` : undefined));
  return r ?? null;
}

export async function createTag(ctx: ProjectCtx, input: { opId: string; id: string; name: string; color: string | null }) {
  if (ctx.role === 'guest') throw forbidden('Neue Tags legen Mitglieder des Projekts an.');
  const { opId, ...request } = input;
  return runOperation<FileTagDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'filetag.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'filetags:' + ctx.projectId}))`);
    const dup = await sameName(tx, ctx.projectId, input.name);
    // R156-01: den vorhandenen Tag nur mitliefern, wenn ich ihn sehe – sonst neutral, ohne Datensatz. Der Name bleibt je
    // Projekt eindeutig; der neutrale Fehler bestätigt höchstens, dass der Name vergeben ist (keine Metadaten, keine ID).
    if (dup) {
      if ((await visibleTagIds(tx, ctx)).has(dup.id)) throw conflict('Diesen Tag gibt es schon.', { tag: dto(dup) });
      throw conflict('Diesen Namen kannst du nicht verwenden – bitte einen anderen wählen.');
    }
    const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(fileTag).where(eq(fileTag.projectId, ctx.projectId));
    if (n >= FILE_TAG_MAX) throw unprocessable(`Höchstens ${FILE_TAG_MAX} Tags je Projekt.`);
    const [row] = await tx
      .insert(fileTag)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, name: input.name, color: input.color, curated: ctx.role === 'lead', createdBy: ctx.actor.id })
      .returning();
    await emitTags(tx, ctx, opId);
    return dto(row!);
  });
}

async function lockTag(tx: Tx, ctx: ProjectCtx, id: string) {
  const [row] = await tx
    .select()
    .from(fileTag)
    .where(and(eq(fileTag.projectId, ctx.projectId), eq(fileTag.id, id)))
    .for('update');
  if (!row) throw notFound('Diesen Tag gibt es nicht mehr.');
  return row;
}

export async function updateTag(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; patch: { name?: string; color?: string | null; curated?: boolean } }) {
  if (ctx.role !== 'lead') throw forbidden('Tags umbenennen und pflegen darf die Projektleitung.');
  const { opId, ...request } = input;
  return runOperation<FileTagDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'filetag.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockTag(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(dto(row));
    if (input.patch.name && (await sameName(tx, ctx.projectId, input.patch.name, id))) throw conflict('Diesen Namen trägt schon ein anderer Tag – „Zusammenführen“ verbindet beide.');
    const [u] = await tx
      .update(fileTag)
      .set({ name: input.patch.name ?? row.name, color: input.patch.color === undefined ? row.color : input.patch.color, curated: input.patch.curated ?? row.curated, version: row.version + 1 })
      .where(eq(fileTag.id, id))
      .returning();
    await emitTags(tx, ctx, opId);
    return dto(u!);
  });
}

/** Zusammenführen: Dateien von `id` bekommen `into`, dann verschwindet `id` (Leitung) */
export async function mergeTag(ctx: ProjectCtx, id: string, input: { opId: string; into: string }) {
  if (ctx.role !== 'lead') throw forbidden('Tags zusammenführen darf die Projektleitung.');
  if (id === input.into) throw unprocessable('Ein Tag lässt sich nicht mit sich selbst zusammenführen.');
  return runOperation<{ moved: number }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'filetag.merge', request: { id, into: input.into } }, 200, async (tx) => {
    await lockTag(tx, ctx, id);
    await lockTag(tx, ctx, input.into);
    const moved = await tx.execute(
      sql`insert into ${fileTagLink} (project_id, file_id, tag_id) select project_id, file_id, ${input.into} from ${fileTagLink} where tag_id = ${id} on conflict do nothing`,
    );
    await tx.delete(fileTag).where(eq(fileTag.id, id));
    await emitTags(tx, ctx, input.opId);
    return { moved: Number((moved as unknown as { rowCount?: number }).rowCount ?? 0) };
  });
}

export async function deleteTag(ctx: ProjectCtx, id: string, opId: string) {
  if (ctx.role !== 'lead') throw forbidden('Tags entfernen darf die Projektleitung.');
  return runOperation<{ ok: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'filetag.delete', request: { id } }, 200, async (tx) => {
    await lockTag(tx, ctx, id);
    await tx.delete(fileTag).where(eq(fileTag.id, id));
    await emitTags(tx, ctx, opId);
    return { ok: true };
  });
}

/**
 * Tags hinzufügen/entfernen an einer oder vielen Dateien – nie „alle ersetzen“. Jede Datei wird einzeln geprüft
 * (sichtbar, nicht im Papierkorb); Ergebnis zählt geändert/unverändert und nennt übersprungene mit Grund.
 */
export async function setFileTags(ctx: ProjectCtx, input: { opId: string; fileIds: string[]; add: string[]; remove: string[] }) {
  const { opId, ...request } = input;
  return runOperation<FileTagsResultDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.tags', request: { projectId: ctx.projectId, ...request } }, 200, async (tx) => {
    const ids = [...new Set(input.fileIds)];
    const tags = [...new Set([...input.add, ...input.remove])];
    // R156-01: nur Tags, die ich sehe – nicht sichtbare sehen aus wie gelöschte (gleiche Antwort, keine Unterscheidung)
    const seen = tags.length ? await visibleTagIds(tx, ctx) : new Set<string>();
    if (tags.some((t) => !seen.has(t))) throw unprocessable('Einen der Tags gibt es nicht mehr.');
    const rows = await tx
      .select()
      .from(file)
      .where(and(eq(file.projectId, ctx.projectId), inArray(file.id, ids), isNull(file.deletedAt), areaCondition(ctx.access, fileArea)))
      .for('update');
    const ok = new Set(rows.map((r) => r.id));
    const skipped = ids.filter((id) => !ok.has(id)).map((id) => ({ id, reason: 'gone' as const }));
    const before = await tagIdsOf(tx, [...ok]);
    let changed = 0;
    for (const r of rows) {
      const have = new Set(before.get(r.id) ?? []);
      const add = input.add.filter((t) => !have.has(t));
      const remove = input.remove.filter((t) => have.has(t) && !input.add.includes(t));
      if (!add.length && !remove.length) continue;
      if (add.length) await tx.insert(fileTagLink).values(add.map((tagId) => ({ projectId: ctx.projectId, fileId: r.id, tagId }))).onConflictDoNothing();
      if (remove.length) await tx.delete(fileTagLink).where(and(eq(fileTagLink.fileId, r.id), inArray(fileTagLink.tagId, remove)));
      changed++;
    }
    if (changed) {
      const changedRows = rows.filter((r) => {
        const have = new Set(before.get(r.id) ?? []);
        return input.add.some((t) => !have.has(t)) || input.remove.some((t) => have.has(t) && !input.add.includes(t));
      });
      for (const d of await fileDtos(tx, changedRows, ctx.access)) {
        const [f] = d.folderId ? await tx.select({ areaId: folder.areaId }).from(folder).where(eq(folder.id, d.folderId)) : [];
        await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'file.changed', actorId: ctx.actor.id, opId, entityId: d.id, payload: d, area: f?.areaId ?? null });
      }
      await emitTags(tx, ctx, opId);
    }
    return { changed, unchanged: rows.length - changed, skipped };
  });
}

/* ---------- gespeicherte Datei-Ansichten ---------- */

export const FILE_VIEWS_MAX = 30;
export interface FileViewDto {
  id: string;
  name: string;
  state: FileViewState;
  shared: boolean;
  /** darf ich ändern/löschen */
  mine: boolean;
  version: number;
}
const viewDto = (r: typeof fileView.$inferSelect, ctx: ProjectCtx): FileViewDto => ({ id: r.id, name: r.name, state: r.state, shared: r.shared, mine: r.ownerId === ctx.actor.id || (r.shared && ctx.role === 'lead'), version: r.version });

export async function listViews(q: Q, ctx: ProjectCtx): Promise<FileViewDto[]> {
  const rows = await q
    .select()
    .from(fileView)
    .where(and(eq(fileView.projectId, ctx.projectId), or(eq(fileView.ownerId, ctx.actor.id), eq(fileView.shared, true))))
    .orderBy(sql`${fileView.name} collate "werft_natural"`, asc(fileView.id));
  return rows.map((r) => viewDto(r, ctx));
}

export async function saveView(ctx: ProjectCtx, input: { opId: string; id?: string; expectedVersion?: number; name: string; state: FileViewState; shared: boolean }) {
  if (input.shared && ctx.role !== 'lead') throw forbidden('Ansichten für alle legt die Projektleitung an.');
  const { opId, ...request } = input;
  return runOperation<FileViewDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'fileview.save', request: { projectId: ctx.projectId, ...request } }, 200, async (tx) => {
    if (input.id) {
      const [row] = await tx
        .select()
        .from(fileView)
        .where(and(eq(fileView.id, input.id), eq(fileView.projectId, ctx.projectId)))
        .for('update');
      if (!row || (!row.shared && row.ownerId !== ctx.actor.id)) throw notFound('Diese Ansicht gibt es nicht mehr.');
      if (row.ownerId !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Diese Ansicht darf nur ändern, wer sie angelegt hat, oder die Projektleitung.');
      if (input.expectedVersion !== undefined && row.version !== input.expectedVersion) throw versionConflict(viewDto(row, ctx));
      const [u] = await tx.update(fileView).set({ name: input.name, state: input.state, shared: input.shared, version: row.version + 1 }).where(eq(fileView.id, row.id)).returning();
      if (row.shared || input.shared) await emitTags(tx, ctx, opId);
      return viewDto(u!, ctx);
    }
    const mine = await tx.select({ id: fileView.id }).from(fileView).where(and(eq(fileView.projectId, ctx.projectId), eq(fileView.ownerId, ctx.actor.id)));
    if (mine.length >= FILE_VIEWS_MAX) throw unprocessable(`Höchstens ${FILE_VIEWS_MAX} eigene Ansichten je Projekt.`);
    const [row] = await tx.insert(fileView).values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, ownerId: ctx.actor.id, name: input.name, state: input.state, shared: input.shared }).returning();
    if (input.shared) await emitTags(tx, ctx, opId);
    return viewDto(row!, ctx);
  });
}

export async function deleteView(ctx: ProjectCtx, id: string, opId: string) {
  return runOperation<{ ok: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'fileview.delete', request: { id } }, 200, async (tx) => {
    const [row] = await tx
      .select()
      .from(fileView)
      .where(and(eq(fileView.id, id), eq(fileView.projectId, ctx.projectId)))
      .for('update');
    if (!row || (!row.shared && row.ownerId !== ctx.actor.id)) throw notFound('Diese Ansicht gibt es nicht mehr.');
    if (row.ownerId !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Diese Ansicht darf nur löschen, wer sie angelegt hat, oder die Projektleitung.');
    await tx.delete(fileView).where(eq(fileView.id, id));
    if (row.shared) await emitTags(tx, ctx, opId);
    return { ok: true };
  });
}
