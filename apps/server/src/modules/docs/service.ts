import { excerptOf } from '../comments/service.js';
import { randomUUID } from 'node:crypto';
import { VIDEO_TYPES, validVideoUpload } from './assets.js';
import { and, asc, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import { descriptionText, keyBetween, mentionsIn, PositionCollisionError, type DescriptionNode } from '@werft/domain';
import type { MinutesContent, PageCommentDto, PageDto, PageVersionDetailDto, TaskDto } from '@werft/contracts';
import { AppError, forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import * as files from '../../platform/files.js';
import { runOperation } from '../../platform/ops.js';
import { assertArea } from '../areas/service.js';
import { notify } from '../notifications/service.js';
import { touchActivity } from '../projects/repository.js';
import { insertTask, type ProjectCtx } from '../tasks/service.js';
import { addLinkTx, checkRef } from '../links/service.js';
import { ctxSees, emitAccessChanged, retagEvents } from '../access/service.js';
import * as repo from './repository.js';
import { docToJson, emptyState, jsonToHtml, jsonToState, jsonToText, pageRefsOf } from './richtext.js';
import type { JSONContent } from '@tiptap/core';
import { resetRoom } from './rooms.js';
import { templateContent } from './noteMetadata.js';
import { markdownToJson } from './markdown.js';
import { t } from '../../platform/i18n/index.js';

const { docPage, docContent, docVersion, docContributor, docComment, docAsset, projectMember } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

/** Area of a page (P15) – guided by trigger on all levels */
async function pageArea(tx: Tx, pageId: string): Promise<string | null> {
  const [r] = await tx.select({ areaId: docPage.areaId }).from(docPage).where(eq(docPage.id, pageId));
  return r?.areaId ?? null;
}

/** Automatic version at most every 10 minutes of active editing */
export const AUTO_VERSION_MS = 10 * 60_000;

async function emitPage(tx: Tx, ctx: ProjectCtx, opId: string | null, dto: PageDto, meta?: Record<string, unknown> | null) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'page.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, meta: meta ?? null, area: dto.areaId });
  await touchActivity(tx, ctx.projectId);
}

function placeAmong(siblings: { id: string; position: string }[], selfId: string, afterId?: string | null, beforeId?: string | null): string {
  const others = siblings.filter((x) => x.id !== selfId);
  const after = afterId ? others.find((x) => x.id === afterId) : undefined;
  const before = beforeId ? others.find((x) => x.id === beforeId) : undefined;
  if ((afterId && !after) || (beforeId && !before)) throw unprocessable('Die Nachbarseite liegt nicht an dieser Stelle.');
  try {
    if (after) return keyBetween(after.position, before?.position ?? others[others.indexOf(after) + 1]?.position ?? null);
    if (before) return keyBetween(others[others.indexOf(before) - 1]?.position ?? null, before.position);
  } catch (err) {
    if (!(err instanceof PositionCollisionError)) throw err;
  }
  return keyBetween(others.at(-1)?.position ?? null, null);
}

async function siblings(tx: Tx, projectId: string, parentId: string | null) {
  return tx
    .select({ id: docPage.id, position: docPage.position })
    .from(docPage)
    .where(and(eq(docPage.projectId, projectId), parentId ? eq(docPage.parentId, parentId) : isNull(docPage.parentId), isNull(docPage.archivedAt)))
    .orderBy(asc(docPage.position), asc(docPage.id));
}

async function lockTree(tx: Tx, projectId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pages/${projectId}`}))`);
}

/* ---------- Pages ---------- */

/** New page – without title “Without title”, to the end (or after a page); empty or with selected starting template. */
export async function createPage(ctx: ProjectCtx, input: { opId: string; id?: string; title?: string; parentId?: string | null; afterId?: string; areaId?: string | null; noteDate?: string | null; tags?: string[]; template?: 'meeting' | 'decision'; eventId?: string; minutes?: MinutesContent; text?: string }) {
  const { opId, ...request } = input;
  return runOperation<PageDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    await lockTree(tx, ctx.projectId);
    const parentId = input.parentId ?? null;
    if (parentId) {
      const p = await repo.getPage(tx, ctx.projectId, parentId);
      if (!p || p.archivedAt || !ctxSees(ctx, p.areaId)) throw unprocessable('Diese Seite gibt es nicht mehr.', { parentId: ['unbekannt'] });
    }
    const position = placeAmong(await siblings(tx, ctx.projectId, parentId), '', input.afterId ?? null);
    // Area only for top level sides (P14); bottom sides belong to their top side
    const areaId = parentId ? null : await assertArea(tx, ctx, input.areaId);
    if (input.id && (await tx.select({ id: docPage.id }).from(docPage).where(eq(docPage.id, input.id))).length) throw unprocessable('Diese Seiten-ID ist schon vergeben.');
    const [row] = await tx
      .insert(docPage)
      .values({ ...(input.id ? { id: input.id } : {}), workspaceId: ctx.workspaceId, projectId: ctx.projectId, parentId, areaId, title: input.title ?? t('Ohne Titel'), noteDate: input.noteDate, tags: input.tags, position, createdBy: ctx.actor.id, updatedBy: ctx.actor.id })
      .returning();
    // ADR 0226: Meeting minutes for an event
    const event = input.eventId ? await meetingEvent(tx, ctx, input.eventId) : null;
    const json = event ? templateContent('meeting', event, input.minutes) : input.template ? templateContent(input.template) : input.text?.trim() ? textToJson(input.title ?? '', input.text.trim()) : null;
    await tx.insert(docContent).values({ pageId: row!.id, projectId: ctx.projectId, docId: randomUUID(), state: json ? Buffer.from(jsonToState(json)) : emptyState(), ...(json ? { html: jsonToHtml(json), text: jsonToText(json) } : {}) });
    const dto = repo.toPageDto(row!);
    await emitPage(tx, ctx, opId, dto, { action: 'page-created', name: dto.title });
    if (event) await addLinkTx(tx, ctx, opId, { kind: 'page', id: dto.id }, { kind: 'event', id: event.id }, [areaId, event.areaId]);
    return dto;
  });
}

/** ADR 0226: Date for a protocol – same visual and project review as when linking */
async function meetingEvent(tx: Tx, ctx: ProjectCtx, id: string) {
  await checkRef(tx, ctx, { kind: 'event', id });
  const [e] = await tx.select({ id: schema.projectEvent.id, areaId: schema.projectEvent.areaId, agenda: schema.projectEvent.agenda }).from(schema.projectEvent).where(and(eq(schema.projectEvent.id, id), eq(schema.projectEvent.projectId, ctx.projectId)));
  if (!e) throw notFound();
  return e;
}

/**
 * ADR 0066: Create a page with text content in an ongoing operation (e.g. handover note of a rule).
 */
export async function insertPageWithText(tx: Tx, ctx: ProjectCtx, opId: string, input: { title: string; body: string; areaId: string | null }): Promise<string> {
  await lockTree(tx, ctx.projectId);
  const position = placeAmong(await siblings(tx, ctx.projectId, null), '', null);
  const [row] = await tx
    .insert(docPage)
    .values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, parentId: null, areaId: input.areaId, title: input.title, position, createdBy: ctx.actor.id, updatedBy: ctx.actor.id })
    .returning();
  const json = textToJson(input.title, input.body);
  await tx.insert(docContent).values({ pageId: row!.id, projectId: ctx.projectId, docId: randomUUID(), state: Buffer.from(jsonToState(json)), html: jsonToHtml(json), text: jsonToText(json) });
  await emitPage(tx, ctx, opId, repo.toPageDto(row!), { action: 'page-created', name: row!.title });
  return row!.id;
}

/** Text → Page content: Markdown (0.371.6 – Headings, lists, tables, bold, links); plain text remains paragraphs */
function textToJson(title: string, body: string): JSONContent {
  void title;
  return markdownToJson(body);
}

export async function renamePage(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; patch: { title?: string; noteDate?: string | null; tags?: string[] } }) {
  const { opId, ...request } = input;
  return runOperation<PageDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await repo.getPage(tx, ctx.projectId, id, true);
    if (!row || row.archivedAt) throw notFound('Diese Seite gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toPageDto(row));
    const [u] = await tx
      .update(docPage)
      .set({ ...input.patch, version: row.version + 1, updatedAt: new Date(), updatedBy: ctx.actor.id, updatedByLink: null })
      .where(eq(docPage.id, id))
      .returning();
    const dto = repo.toPageDto(u!);
    await emitPage(tx, ctx, opId, dto);
    return dto;
  });
}

/** Moving (other top side or other place); never in yourself or your own bottom */
export async function movePage(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; parentId: string | null; afterId?: string | null; beforeId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<PageDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.move', request: { id, ...request } }, 200, async (tx) => {
    await lockTree(tx, ctx.projectId);
    const row = await repo.getPage(tx, ctx.projectId, id, true);
    if (!row || row.archivedAt) throw notFound('Diese Seite gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toPageDto(row));
    if (input.parentId) {
      const p = await repo.getPage(tx, ctx.projectId, input.parentId);
      if (!p || p.archivedAt || !ctxSees(ctx, p.areaId)) throw unprocessable('Diese Seite gibt es nicht mehr.');
      if ((await repo.subtree(tx, ctx.projectId, id)).includes(input.parentId)) throw unprocessable('Eine Seite kann nicht unter sich selbst liegen.');
    }
    const position = placeAmong(await siblings(tx, ctx.projectId, input.parentId), id, input.afterId, input.beforeId);
    const [u] = await tx.update(docPage).set({ parentId: input.parentId, position, version: row.version + 1 }).where(eq(docPage.id, id)).returning();
    const dto = repo.toPageDto(u!);
    await emitPage(tx, ctx, opId, dto);
    if (row.areaId !== u!.areaId) {
      await retagEvents(tx, ctx.projectId, await repo.subtree(tx, ctx.projectId, id), u!.areaId, true);
      await emitAccessChanged(tx, ctx, opId);
    }
    return dto;
  });
}

/** Assigning the side of the uppermost level to an area (P14; zero = General) */
export async function assignPageArea(ctx: ProjectCtx, id: string, input: { opId: string; areaId: string | null; expectedVersion?: number; sourceAreaId?: string | null; moveRoot?: boolean; parentId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<PageDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.area', request: { id, ...request } }, 200, async (tx) => {
    await lockTree(tx, ctx.projectId);
    const row = await repo.getPage(tx, ctx.projectId, id, true);
    if (!row || row.archivedAt) throw notFound('Diese Seite gibt es nicht mehr.');
    if (row.parentId && !input.moveRoot) throw unprocessable('Nur Seiten der obersten Ebene gehören zu einem Bereich.');
    const areaId = await assertArea(tx, ctx, input.areaId);
    if (!ctxSees(ctx, row.areaId)) throw notFound();
    if (input.expectedVersion !== undefined && row.version !== input.expectedVersion) throw versionConflict(repo.toPageDto(row));
    if (input.sourceAreaId !== undefined && row.areaId !== input.sourceAreaId) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
    const parentId = input.moveRoot ? input.parentId ?? null : row.parentId;
    if (parentId) {
      const parent = await repo.getPage(tx, ctx.projectId, parentId);
      if (!parent || parent.archivedAt || parent.areaId !== areaId || !ctxSees(ctx, parent.areaId)) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
      if ((await repo.subtree(tx, ctx.projectId, id)).includes(parentId)) throw unprocessable('Eine Seite kann nicht unter sich selbst liegen.');
    }

    const [u] = await tx.update(docPage).set({ areaId, parentId, ...(input.moveRoot ? { position: placeAmong(await siblings(tx, ctx.projectId, parentId), id) } : {}), version: row.version + 1 }).where(eq(docPage.id, id)).returning();
    const dto = repo.toPageDto(u!);
    await emitPage(tx, ctx, opId, dto);
    if (row.areaId !== areaId) {
      await retagEvents(tx, ctx.projectId, await repo.subtree(tx, ctx.projectId, id), areaId, true);
      await emitAccessChanged(tx, ctx, opId);
    }
    return dto;
  });
}

/** Area resolved: Pages one level up (in the operation of the area) */
export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx.update(docPage).set({ areaId: to, version: sql`${docPage.version} + 1` }).where(and(eq(docPage.projectId, projectId), eq(docPage.areaId, from)));
}

/** In the trash or back – always with all undersides */
export async function archivePage(ctx: ProjectCtx, id: string, opId: string, restore = false) {
  return runOperation<PageDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: restore ? 'page.restore' : 'page.archive', request: { id } }, 200, async (tx) => {
    await lockTree(tx, ctx.projectId);
    const row = await repo.getPage(tx, ctx.projectId, id, true);
    if (!row) throw notFound('Diese Seite gibt es nicht mehr.');
    const ids = await repo.subtree(tx, ctx.projectId, id);
    const now = new Date();
    // Getting back under a deleted top page? Then to the top level
    let parentId = row.parentId;
    if (restore && parentId) {
      const p = await repo.getPage(tx, ctx.projectId, parentId);
      if (!p || p.archivedAt) parentId = null;
    }
    await tx
      .update(docPage)
      .set({ archivedAt: restore ? null : now, version: sql`${docPage.version} + 1` })
      .where(and(eq(docPage.projectId, ctx.projectId), inArray(docPage.id, ids), restore ? sql`${docPage.archivedAt} is not null` : isNull(docPage.archivedAt)));
    const [u] = await tx.update(docPage).set({ parentId }).where(eq(docPage.id, id)).returning();
    for (const pid of ids) resetRoomLater(pid);
    const dto = repo.toPageDto(u!);
    await emitEvent(tx, {
      scope: scopeOf(ctx.projectId),
      workspaceId: ctx.workspaceId,
      type: restore ? 'page.changed' : 'page.removed',
      actorId: ctx.actor.id,
      opId,
      entityId: id,
      payload: restore ? dto : { id, ids },
      meta: { action: restore ? 'page-restored' : 'page-archived', name: row.title },
      area: u!.areaId,
    });
    return dto;
  });
}

/** Close rooms of deleted pages – after committing so that no one continues writing to a deleted page */
function resetRoomLater(pageId: string) {
  setTimeout(() => resetRoom(pageId), 0);
}

/* ---------- Saving from Space (rooms.ts) ---------- */

/**
 * File a page’s status (accessed from the live room): content with HTML and text, co-writer, “last edited”,
 * automatic version if applicable. Delivers false if the document has since been replaced (docId).
 */
export async function persistContent(page: { pageId: string; projectId: string; workspaceId: string }, docId: string, live: Y.Doc, actors: string[]): Promise<'ok' | 'stale' | 'gone'> {
  return db.transaction(async (tx) => {
    const row = await repo.getPage(tx, page.projectId, page.pageId, true);
    if (!row || row.archivedAt) return 'gone';
    const [cur] = await tx.select({ docId: docContent.docId, text: docContent.text, html: docContent.html, state: docContent.state }).from(docContent).where(eq(docContent.pageId, page.pageId)).for('update');
    if (cur && cur.docId !== docId) return 'stale';
    // ADR 0275: another server process may have stored changes this room has not received yet – store the union (CRDT)
    let doc = live;
    if (cur?.state) {
      doc = new Y.Doc();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(live));
      Y.applyUpdate(doc, cur.state);
    }
    const json = docToJson(doc);
    const html = jsonToHtml(json);
    const text = jsonToText(json);
    if (text.length > 1_000_000) throw new AppError(422, 'unprocessable', 'Die Seite ist zu lang (höchstens 1 Million Zeichen).');
    const state = Y.encodeStateAsUpdate(doc);
    if (doc !== live) doc.destroy();
    const changed = !cur || cur.html !== html;
    await tx
      .insert(docContent)
      .values({ pageId: page.pageId, projectId: page.projectId, docId, state, html, text, updatedAt: new Date() })
      .onConflictDoUpdate({ target: docContent.pageId, set: { state, html, text, updatedAt: new Date() } });
    // ADR 0136: Page references for back references (only pages of the same project)
    await syncPageRefs(tx, page.projectId, page.pageId, pageRefsOf(json));
    if (!changed || !actors.length) return 'ok';
    const now = new Date();
    // P22: Co-writers via a share link carry "~Name" (no account)
    const linkName = (a: string) => (a.startsWith('~') ? a.slice(1) : null);
    for (const a of new Set(actors)) {
      const name = linkName(a);
      if (name) {
        await tx
          .insert(schema.docLinkContributor)
          .values({ projectId: page.projectId, pageId: page.pageId, name, lastAt: now })
          .onConflictDoUpdate({ target: [schema.docLinkContributor.pageId, schema.docLinkContributor.name], set: { lastAt: now } });
      } else {
        await tx.insert(docContributor).values({ projectId: page.projectId, pageId: page.pageId, userId: a, lastAt: now }).onConflictDoUpdate({ target: [docContributor.pageId, docContributor.userId], set: { lastAt: now } });
      }
    }
    const last = actors.at(-1)!;
    const viaLink = linkName(last);
    const [u] = await tx
      .update(docPage)
      .set({ updatedAt: now, updatedBy: viaLink ? null : last, updatedByLink: viaLink })
      .where(eq(docPage.id, page.pageId))
      .returning();
    // An open writing room can remain during a workgroup move.
    await emitEvent(tx, { scope: scopeOf(page.projectId), workspaceId: row.workspaceId, type: 'page.changed', actorId: viaLink ? null : last, opId: null, entityId: page.pageId, payload: repo.toPageDto(u!), area: u!.areaId });
    await touchActivity(tx, page.projectId);
    const lastV = await repo.lastVersion(tx, page.pageId);
    if (!lastV || now.getTime() - lastV.createdAt.getTime() >= AUTO_VERSION_MS) {
      await addVersion(tx, page.projectId, page.pageId, { kind: 'auto', state, html, text, by: last, since: lastV?.createdAt ?? null });
    }
    return 'ok';
  });
}

async function addVersion(tx: Tx, projectId: string, pageId: string, v: { kind: 'auto' | 'manual' | 'restore'; label?: string | null; state: Uint8Array; html: string; text: string; by: string; since: Date | null }) {
  const last = await repo.lastVersion(tx, pageId);
  const authors = await repo.contributorsSince(tx, pageId, v.since);
  const [row] = await tx
    .insert(docVersion)
    .values({ projectId, pageId, number: (last?.number ?? 0) + 1, kind: v.kind, label: v.label ?? null, state: v.state, html: v.html, text: v.text, authors: authors.length ? authors : [v.by], createdBy: v.by.startsWith('~') ? null : v.by })
    .returning();
  return row!;
}

/* ---------- Versions ---------- */

/**
 * Stage C (receipt): save the saved status of a page as a named version within another operation. Save the room
 * beforehand (`flushPage`), otherwise the last typed is missing.
 */
export async function snapshotVersion(tx: Tx, projectId: string, pageId: string, by: string, label: string) {
  const [c] = await tx.select().from(docContent).where(eq(docContent.pageId, pageId));
  const last = await repo.lastVersion(tx, pageId);
  return addVersion(tx, projectId, pageId, { kind: 'manual', label, state: c?.state ?? emptyState(), html: c?.html ?? '', text: c?.text ?? '', by, since: last?.createdAt ?? null });
}

/** ‘Secure status’: current version as a named version (after the room has been saved) */
export async function saveVersion(ctx: ProjectCtx, pageId: string, input: { opId: string; label?: string }) {
  const { opId, ...request } = input;
  return runOperation<ReturnType<typeof repo.toVersionDto>>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.version', request: { pageId, ...request } }, 201, async (tx) => {
    const row = await repo.getPage(tx, ctx.projectId, pageId, true);
    if (!row || row.archivedAt) throw notFound('Diese Seite gibt es nicht mehr.');
    const [c] = await tx.select().from(docContent).where(eq(docContent.pageId, pageId));
    const last = await repo.lastVersion(tx, pageId);
    const v = await addVersion(tx, ctx.projectId, pageId, { kind: 'manual', label: input.label || null, state: c?.state ?? emptyState(), html: c?.html ?? '', text: c?.text ?? '', by: ctx.actor.id, since: last?.createdAt ?? null });
    await emitPage(tx, ctx, opId, repo.toPageDto(row), { action: 'page-version', name: row.title, excerpt: input.label || undefined });
    return repo.toVersionDto(v);
  });
}

export async function versionDetail(projectId: string, pageId: string, versionId: string): Promise<PageVersionDetailDto | null> {
  const [v] = await db.select().from(docVersion).where(and(eq(docVersion.projectId, projectId), eq(docVersion.pageId, pageId), eq(docVersion.id, versionId)));
  if (!v) return null;
  const [c] = await db.select({ text: docContent.text }).from(docContent).where(eq(docContent.pageId, pageId));
  return { ...repo.toVersionDto(v), html: v.html, text: v.text, currentText: c?.text ?? '' };
}

/**
 * Restore version: the current version is previously backed up as a version, then the version replaces the
 * content (new document, new docId).
 */
export async function restoreVersion(ctx: ProjectCtx, pageId: string, versionId: string, opId: string) {
  const r = await runOperation<{ restored: number }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.version.restore', request: { pageId, versionId } }, 200, async (tx) => {
    const row = await repo.getPage(tx, ctx.projectId, pageId, true);
    if (!row || row.archivedAt) throw notFound('Diese Seite gibt es nicht mehr.');
    const [v] = await tx.select().from(docVersion).where(and(eq(docVersion.pageId, pageId), eq(docVersion.id, versionId)));
    if (!v) throw notFound('Diese Version gibt es nicht.');
    const [c] = await tx.select().from(docContent).where(eq(docContent.pageId, pageId)).for('update');
    const last = await repo.lastVersion(tx, pageId);
    if (c) await addVersion(tx, ctx.projectId, pageId, { kind: 'restore', label: `vor Wiederherstellen von Version ${v.number}`, state: c.state, html: c.html, text: c.text, by: ctx.actor.id, since: last?.createdAt ?? null });
    // New document from the contents of the version (not the old Yjs history – otherwise deleted parts would come back)
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, v.state);
    const state = Y.encodeStateAsUpdate(fresh);
    await tx
      .insert(docContent)
      .values({ pageId, projectId: ctx.projectId, docId: randomUUID(), state, html: v.html, text: v.text })
      .onConflictDoUpdate({ target: docContent.pageId, set: { docId: randomUUID(), state, html: v.html, text: v.text, updatedAt: new Date() } });
    const [u] = await tx.update(docPage).set({ updatedAt: new Date(), updatedBy: ctx.actor.id, updatedByLink: null }).where(eq(docPage.id, pageId)).returning();
    await emitPage(tx, ctx, opId, repo.toPageDto(u!), { action: 'page-version', name: row.title, excerpt: `Version ${v.number} wiederhergestellt` });
    return { restored: v.number };
  });
  if (!r.replayed) resetRoom(pageId);
  return r;
}

/* ---------- Comments on text passages ---------- */

async function emitComment(tx: Tx, ctx: ProjectCtx, opId: string, dto: PageCommentDto) {
  await lockTree(tx, ctx.projectId);
  if (!ctxSees(ctx, await pageArea(tx, dto.pageId))) throw notFound();
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'page.comment.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, area: await pageArea(tx, dto.pageId) });
}

export async function createComment(ctx: ProjectCtx, pageId: string, input: { opId: string; id: string; threadId?: string; body: string; bodyDoc?: DescriptionNode | null; quote?: string }) {
  const { opId, ...request } = input;
  return runOperation<PageCommentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.comment.create', request: { pageId, ...request } }, 201, (tx) => insertPageComment(tx, ctx, opId, pageId, input));
}

/** Comment within an ongoing operation (ADR 0220: reply by mail) */
export async function insertPageComment(tx: Tx, ctx: ProjectCtx, opId: string, pageId: string, raw: { id: string; threadId?: string; body: string; bodyDoc?: DescriptionNode | null; quote?: string }): Promise<PageCommentDto> {
  {
    // ADR 0230: with document the plain text is derived from it (mentions as <@id>) – never two truths
    const input = { ...raw, body: raw.bodyDoc ? descriptionText(raw.bodyDoc).trim() : raw.body };
    if (!input.body) throw unprocessable('Bitte etwas schreiben.');
    const page = await repo.getPage(tx, ctx.projectId, pageId);
    if (!page || page.archivedAt) throw notFound('Diese Seite gibt es nicht mehr.');
    const threadId = input.threadId ?? input.id;
    if (input.threadId) {
      const [root] = await tx.select().from(docComment).where(and(eq(docComment.pageId, pageId), eq(docComment.id, input.threadId)));
      if (!root) throw unprocessable('Diesen Kommentar gibt es nicht mehr.');
    }
    const [exists] = await tx.select({ id: docComment.id }).from(docComment).where(eq(docComment.id, input.id));
    if (exists) throw unprocessable('Diese Kommentar-ID ist schon vergeben.');
    // Mentions only by project members
    const wanted = mentionsIn(input.body);
    const members = wanted.length ? (await tx.select({ userId: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, ctx.projectId), inArray(projectMember.userId, wanted)))).map((r) => r.userId) : [];
    const [row] = await tx
      .insert(docComment)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, pageId, threadId, authorId: ctx.actor.id, body: input.body, bodyDoc: input.bodyDoc ?? null, quote: input.threadId ? null : (input.quote ?? null) })
      .returning();
    const dto = repo.toCommentDto(row!);
    await emitComment(tx, ctx, opId, dto);
    // Notify: Mentioned; in the thread all previously involved, otherwise who created the page
    const thread = await tx.select({ authorId: docComment.authorId }).from(docComment).where(and(eq(docComment.threadId, threadId), isNull(docComment.deletedAt)));
    const others = input.threadId ? thread.map((t) => t.authorId).filter((x): x is string => !!x) : page.createdBy ? [page.createdBy] : [];
    // ADR 0217: full comment (names instead of IDs) and the commented position
    const detail = { text: await excerptOf(tx, ctx.projectId, input.body, true), facts: (input.threadId ? [] : input.quote ? [['Zur Stelle', `„${input.quote.slice(0, 400)}“`]] : []) as [string, string][] };
    const base = { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, pageId, threadId, actorId: ctx.actor.id, title: page.title, excerpt: input.body.replace(/<@[^>]+>/g, '@').slice(0, 200), detail };
    await notify(tx, { ...base, kind: 'mention', userIds: members });
    await notify(tx, { ...base, kind: 'comment', userIds: others.filter((u) => !members.includes(u)) });
    return dto;
  }
}

/**
 * Project Island W11: “As a task” from marked text – an operation: task (checked list) with the text status at
 * the time of derivation as a description, linking with the note as an occasion (“Originated from”) opId
 * Repetition or double-click gives the same task.
 */
export async function taskFromText(ctx: ProjectCtx, pageId: string, input: { opId: string; title: string; listId?: string; quote?: string; safeList?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<{ task: TaskDto }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.task', request: { pageId, ...request } }, 201, async (tx) => {
    const page = await repo.getPage(tx, ctx.projectId, pageId);
    if (!page || page.archivedAt) throw notFound('Diese Seite gibt es nicht mehr.');
    const quote = input.quote?.trim();
    const day = new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Berlin' });
    // The title of the note is deliberately not in the text: the link only shows him who is allowed to see the note (W11)
    const description = quote ? `${quote.split('\n').map((l) => `> ${l}`).join('\n')}\n\n— Aus einer Notiz, Stand ${day}` : '— Aus einer Notiz';
    const task = await insertTask(tx, ctx, opId, { origin: 'content', title: input.title, ...(input.listId ? { listId: input.listId } : {}), description: description.slice(0, 100_000) }, { areaId: page.areaId, createList: !!input.safeList });
    const [row] = await tx.select({ areaId: schema.task.areaId }).from(schema.task).where(eq(schema.task.id, task.id));
    await addLinkTx(tx, ctx, opId, { kind: 'page', id: pageId }, { kind: 'task', id: task.id }, [page.areaId, row?.areaId ?? null], true);
    return { task };
  });
}

/** Edit (only own) and Do/Reopen (all, only on the first comment of a thread) */
export async function updateComment(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; patch: { body?: string; bodyDoc?: DescriptionNode | null; resolved?: boolean } }) {
  const { opId, ...request } = input;
  return runOperation<PageCommentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.comment.update', request: { id, ...request } }, 200, async (tx) => {
    const [row] = await tx.select().from(docComment).where(and(eq(docComment.projectId, ctx.projectId), eq(docComment.id, id))).for('update');
    if (!row || row.deletedAt) throw notFound('Diesen Kommentar gibt es nicht mehr.');
    // ADR 0230: new document replaces text and format; only plain text removes the format
    const docText = input.patch.bodyDoc ? descriptionText(input.patch.bodyDoc).trim() : undefined;
    if (docText !== undefined && !docText) throw unprocessable('Bitte etwas schreiben.');
    const newBody = docText ?? input.patch.body;
    if (newBody !== undefined) {
      if (row.authorId !== ctx.actor.id) throw forbidden('Nur eigene Kommentare lassen sich bearbeiten.');
      if (row.version !== input.expectedVersion) throw versionConflict(repo.toCommentDto(row));
    }
    if (input.patch.resolved !== undefined && row.threadId !== row.id) throw unprocessable('Erledigt wird der ganze Thread am ersten Kommentar.');
    const [u] = await tx
      .update(docComment)
      .set({
        body: newBody ?? row.body,
        bodyDoc: newBody === undefined ? row.bodyDoc : (input.patch.bodyDoc ?? null),
        editedAt: newBody !== undefined ? new Date() : row.editedAt,
        resolvedAt: input.patch.resolved === undefined ? row.resolvedAt : input.patch.resolved ? (row.resolvedAt ?? new Date()) : null,
        resolvedBy: input.patch.resolved === undefined ? row.resolvedBy : input.patch.resolved ? ctx.actor.id : null,
        version: row.version + 1,
      })
      .where(eq(docComment.id, id))
      .returning();
    const dto = repo.toCommentDto(u!);
    await emitComment(tx, ctx, opId, dto);
    return dto;
  });
}

export async function removeComment(ctx: ProjectCtx & { role: string }, id: string, opId: string) {
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.comment.remove', request: { id } }, 200, async (tx) => {
    const [row] = await tx.select().from(docComment).where(and(eq(docComment.projectId, ctx.projectId), eq(docComment.id, id))).for('update');
    if (!row || row.deletedAt) throw notFound('Diesen Kommentar gibt es nicht mehr.');
    if (row.authorId !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Nur eigene Kommentare oder als Projektleitung.');
    // First comment: The whole thread goes
    const ids = row.id === row.threadId ? (await tx.select({ id: docComment.id }).from(docComment).where(eq(docComment.threadId, row.id))).map((r) => r.id) : [row.id];
    await tx.update(docComment).set({ deletedAt: new Date() }).where(inArray(docComment.id, ids));
    for (const cid of ids) {
      await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'page.comment.removed', actorId: ctx.actor.id, opId, entityId: cid, payload: { id: cid, pageId: row.pageId, threadId: row.threadId }, area: await pageArea(tx, row.pageId) });
    }
    return { id };
  });
}

/* ---------- Pictures ---------- */

const RASTER = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export async function addAsset(ctx: ProjectCtx, pageId: string, input: { opId: string; mime: string; upload: files.Upload }) {
  const id = randomUUID();
  const storageKey = `${ctx.workspaceId}/${id}`;
  if (!RASTER.includes(input.mime) && !VIDEO_TYPES.includes(input.mime)) {
    await files.discard(input.upload.tmpPath);
    throw unprocessable('Unterstützt werden Bilder (PNG, JPEG, GIF, WebP) und Videos (MP4, WebM).');
  }
  let stored = false;
  try {
    if (VIDEO_TYPES.includes(input.mime) && !(await validVideoUpload(input.mime, input.upload.tmpPath))) throw unprocessable('Die Datei ist kein gültiges MP4- oder WebM-Video.');
    const r = await runOperation<{ id: string; src: string }>(
      { scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'page.asset', request: { pageId, mime: input.mime, sha256: input.upload.sha256 } },
      201,
      async (tx) => {
        const page = await repo.getPage(tx, ctx.projectId, pageId);
        if (!page || page.archivedAt) throw notFound('Diese Seite gibt es nicht mehr.');
        if (!stored) {
          await files.commit(input.upload.tmpPath, storageKey);
          stored = true;
        }
        await tx.insert(docAsset).values({ id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, pageId, mime: input.mime, size: input.upload.size, storageKey, uploaderId: ctx.actor.id });
        return { id, src: `/api/doc-assets/${id}` };
      },
    );
    if (r.replayed) await files.discard(input.upload.tmpPath);
    return r;
  } catch (err) {
    if (stored) await files.remove(storageKey);
    else await files.discard(input.upload.tmpPath);
    throw err;
  }
}

export async function asset(projectId: string, id: string) {
  const [row] = await db.select().from(docAsset).where(and(eq(docAsset.projectId, projectId), eq(docAsset.id, id)));
  return row ?? null;
}

/* ---------- Cleaning up ---------- */

/** Pages longer than `days` Days in the Trash, finally remove (with pictures) */
export async function purgeArchived(days: number): Promise<number> {
  const rows = await db
    .select({ id: docPage.id, projectId: docPage.projectId, workspaceId: docPage.workspaceId })
    .from(docPage)
    .where(and(lt(docPage.archivedAt, sql`now() - make_interval(days => ${days})`), sql`not exists (select 1 from doc_page p where p.id = ${docPage.parentId} and p.archived_at is not null)`))
    .orderBy(desc(docPage.archivedAt))
    .limit(50);
  for (const r of rows) {
    const ids = await repo.subtree(db, r.projectId, r.id);
    const assets = await db.select({ storageKey: docAsset.storageKey }).from(docAsset).where(inArray(docAsset.pageId, ids));
    for (const a of assets) await files.remove(a.storageKey);
    await db.transaction(async (tx) => {
      const area = await pageArea(tx, r.id);
      await tx.delete(docPage).where(eq(docPage.id, r.id));
      await emitEvent(tx, { scope: scopeOf(r.projectId), workspaceId: r.workspaceId, type: 'page.removed', actorId: null, opId: null, entityId: r.id, payload: { id: r.id, ids, purged: true }, area });
    });
  }
  return rows.length;
}

/* ---------- ADR 0136: Wiki – References, Homepage, Knowledge Maintenance ---------- */

export async function syncPageRefs(tx: Tx, projectId: string, pageId: string, refs: string[]) {
  await tx.delete(schema.pageRef).where(eq(schema.pageRef.fromPageId, pageId));
  const targets = refs.filter((r) => r !== pageId);
  if (!targets.length) return;
  const known = await tx.select({ id: docPage.id }).from(docPage).where(and(eq(docPage.projectId, projectId), inArray(docPage.id, targets)));
  if (known.length) await tx.insert(schema.pageRef).values(known.map((k) => ({ projectId, fromPageId: pageId, toPageId: k.id }))).onConflictDoNothing();
}

/** Backreferences: Pages that point to this page – only visible, not in the trash */
export async function backlinks(ctx: ProjectCtx, pageId: string) {
  const all = await repo.pages(db, ctx.projectId, ctx.access);
  const byId = new Map(all.map((p) => [p.id, p]));
  const rows = await db.select({ from: schema.pageRef.fromPageId }).from(schema.pageRef).where(and(eq(schema.pageRef.projectId, ctx.projectId), eq(schema.pageRef.toPageId, pageId)));
  const path = (id: string) => {
    const out: string[] = [];
    let cur = byId.get(id)?.parentId ?? null;
    while (cur && out.length < 20) {
      const p = byId.get(cur);
      if (!p) break;
      out.unshift(p.title);
      cur = p.parentId;
    }
    return out;
  };
  return rows
    .map((r) => byId.get(r.from))
    .filter((p): p is PageDto => !!p)
    .map((p) => ({ id: p.id, title: p.title, path: path(p.id) }))
    .sort((a, b) => a.title.localeCompare(b.title, 'de'));
}

/** Home of the notes (Edit only; the page must be visible) */
export async function setDocsHome(ctx: ProjectCtx & { role: string }, input: { opId: string; pageId: string | null }) {
  if (ctx.role === 'guest' || (ctx.access?.stage && ctx.access.stage !== 'edit')) throw forbidden();
  return runOperation<{ home: string | null }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'docs.home', request: { projectId: ctx.projectId, pageId: input.pageId } }, 200, async (tx) => {
    if (input.pageId) {
      const p = await repo.getPage(tx, ctx.projectId, input.pageId);
      if (!p || p.archivedAt || !ctxSees(ctx, p.areaId)) throw notFound();
    }
    await tx.execute(sql`update project set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{docsHome}', ${input.pageId ? JSON.stringify(input.pageId) : 'null'}::jsonb) where id = ${ctx.projectId}`);
    return { home: input.pageId };
  });
}

export async function docsHome(projectId: string, visible: Set<string>): Promise<string | null> {
  const [p] = await db.select({ home: sql<string | null>`${schema.project.settings}->>'docsHome'` }).from(schema.project).where(eq(schema.project.id, projectId));
  return p?.home && visible.has(p.home) ? p.home : null;
}

/** Knowledge maintenance: responsible (project member), last checked, next check – everything optional */
export async function setReview(ctx: ProjectCtx & { role: string }, id: string, input: { opId: string; expectedVersion: number; patch: { ownerId?: string | null; reviewedOn?: string | null; reviewDue?: string | null } }) {
  if (ctx.role === 'guest') throw forbidden();
  const { opId, ...request } = input;
  return runOperation<PageDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.review', request: { id, ...request } }, 200, async (tx) => {
    const row = await repo.getPage(tx, ctx.projectId, id, true);
    if (!row || row.archivedAt) throw notFound('Diese Seite gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toPageDto(row));
    if (input.patch.ownerId) {
      const [m] = await tx.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, input.patch.ownerId)));
      if (!m || m.role === 'guest') throw unprocessable('Verantwortlich kann nur ein Mitglied des Projekts sein.', { ownerId: ['kein Mitglied'] });
    }
    const p = input.patch;
    const [u] = await tx
      .update(docPage)
      .set({
        reviewOwnerId: p.ownerId === undefined ? row.reviewOwnerId : p.ownerId,
        reviewedOn: p.reviewedOn === undefined ? row.reviewedOn : p.reviewedOn,
        reviewDue: p.reviewDue === undefined ? row.reviewDue : p.reviewDue,
        version: row.version + 1,
      })
      .where(eq(docPage.id, id))
      .returning();
    const dto = repo.toPageDto(u!);
    await emitPage(tx, ctx, opId, dto);
    return dto;
  });
}
