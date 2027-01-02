import { displayFileName } from '../files/displayName.js';
import { lockTree, getFile, fileDto } from './repository.js';
import { emitFile } from './service.js';
import { ctxSees } from '../access/service.js';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FileCommentDto, TaskDto, TaskFeedbackDto } from '@werft/contracts';
import type { ProjectRole } from '@werft/domain';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { areaCondition, seesTask, stageOf, type Access } from '../access/service.js';
import { scopeCondition, type AreaScope } from '../areas/service.js';
import { touchActivity } from '../projects/repository.js';
import { insertTask, type ProjectCtx } from '../tasks/service.js';
import { notify } from '../notifications/service.js';

/**
 * Project Island W08: File feedback. Each feedback is linked to the version under consideration; a new version
 * does not change it (former feedback remains in its version and open until someone clarifies it); the author,
 * project members and guests are allowed to clarify with “Edit”.
 */

const { fileComment, file, fileVersion, fileLink, folder, task } = schema;
type Ctx = ProjectCtx & { role: ProjectRole; access: Access };

/** Comparison of a Mark with Text (ADR 0215) */
const loose = (s: string) => s.toLocaleLowerCase('de').replace(/[^\p{L}\p{N}]+/gu, '');

async function areaOfFile(q: Tx | typeof db, fileId: string): Promise<string | null> {
  const [r] = await q.select({ areaId: folder.areaId }).from(file).leftJoin(folder, eq(folder.id, file.folderId)).where(eq(file.id, fileId));
  return r?.areaId ?? null;
}

async function emitComment(tx: Tx, ctx: Ctx, opId: string, fileId: string, id: string, meta: { action: 'file-commented'; name: string; excerpt?: string } | null = null) {
  await lockTree(tx, ctx.projectId);
  if (!ctxSees(ctx, await areaOfFile(tx, fileId))) throw notFound();
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'file.comment.changed', actorId: ctx.actor.id, opId, entityId: id, payload: { fileId, id }, meta, area: await areaOfFile(tx, fileId) });
  await touchActivity(tx, ctx.projectId);
}

function toDto(r: typeof fileComment.$inferSelect, tasks: Map<string, { id: string; title: string; done: boolean }>): FileCommentDto {
  return {
    id: r.id,
    fileId: r.fileId,
    versionId: r.versionId,
    versionNumber: r.versionNumber,
    parentId: r.parentId,
    authorId: r.authorId,
    body: r.deletedAt ? '' : r.body,
    anchor: r.anchor ?? null,
    state: r.state,
    resolvedBy: r.resolvedBy,
    resolvedAt: r.resolvedAt?.toISOString() ?? null,
    task: r.taskId ? (tasks.get(r.taskId) ?? null) : null,
    createdAt: r.createdAt.toISOString(),
    editedAt: r.editedAt?.toISOString() ?? null,
    deleted: !!r.deletedAt,
    version: r.version,
  };
}

/** Feedback from a file (oldest first); derived tasks only if the person is allowed to see them */
export async function list(ctx: Ctx, fileId: string): Promise<FileCommentDto[]> {
  const rows = await db.select().from(fileComment).where(eq(fileComment.fileId, fileId)).orderBy(asc(fileComment.createdAt), asc(fileComment.id));
  const taskIds = [...new Set(rows.flatMap((r) => (r.taskId ? [r.taskId] : [])))];
  const tasks = new Map<string, { id: string; title: string; done: boolean }>();
  if (taskIds.length) {
    const ts = await db.select({ id: task.id, title: task.title, done: task.completedAt, areaId: task.areaId, archived: task.archivedAt }).from(task).where(inArray(task.id, taskIds));
    for (const x of ts) if (!x.archived && seesTask(ctx.access, { id: x.id, areaId: x.areaId })) tasks.set(x.id, { id: x.id, title: x.title, done: !!x.done });
  }
  // Erased roots without answers disappear altogether; with answers they remain as placeholders
  const withReplies = new Set(rows.filter((r) => r.parentId && !r.deletedAt).map((r) => r.parentId!));
  return rows.filter((r) => !r.deletedAt || (!r.parentId && withReplies.has(r.id))).map((r) => toDto(r, tasks));
}

async function currentVersion(tx: Tx, ctx: Ctx, fileId: string, versionId?: string | null) {
  const [f] = await tx.select().from(file).where(and(eq(file.id, fileId), eq(file.projectId, ctx.projectId)));
  if (!f || f.deletedAt) throw notFound('Diese Datei gibt es nicht mehr.');
  const id = versionId ?? f.currentVersionId;
  const [v] = id ? await tx.select().from(fileVersion).where(and(eq(fileVersion.id, id), eq(fileVersion.fileId, fileId))) : [];
  if (!v) throw unprocessable('Diese Fassung gibt es nicht.', { versionId: ['unbekannt'] });
  return v;
}

export async function create(ctx: Ctx, fileId: string, input: { opId: string; id: string; body: string; parentId?: string | null; versionId?: string | null; anchor?: FileCommentDto['anchor'] }) {
  const { opId, ...request } = input;
  return runOperation<FileCommentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.comment.create', request: { fileId, ...request } }, 201, (tx) => insertComment(tx, ctx, opId, fileId, input));
}

/** Feedback or response within an ongoing operation (ADR 0215: Note after “As Task”) */
export async function insertComment(tx: Tx, ctx: Ctx, opId: string, fileId: string, input: { id: string; body: string; parentId?: string | null; versionId?: string | null; anchor?: FileCommentDto['anchor'] }): Promise<FileCommentDto> {
  {
    let parent: typeof fileComment.$inferSelect | undefined;
    if (input.parentId) {
      [parent] = await tx.select().from(fileComment).where(and(eq(fileComment.id, input.parentId), eq(fileComment.fileId, fileId)));
      if (!parent || parent.parentId) throw unprocessable('Antworten gehen nur auf eine Rückmeldung, nicht auf eine Antwort.', { parentId: ['ungültig'] });
    }
    // Replies are part of the version of their feedback (and do not carry their own mark – ADR 0094)
    const v = parent ? { id: parent.versionId, number: parent.versionNumber } : await currentVersion(tx, ctx, fileId, input.versionId);
    const [row] = await tx
      .insert(fileComment)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, fileId, versionId: v.id, versionNumber: v.number, parentId: parent?.id ?? null, authorId: ctx.actor.id, body: input.body, anchor: parent ? null : (input.anchor ?? null) })
      .returning();
    // An answer to clarified things does not open tacitly again – that decides who clarifies
    const [f] = await tx.select({ name: displayFileName }).from(file).where(eq(file.id, fileId));
    // Note: new feedback → who has filed the version; reply → all parties involved in the feedback
    const to = parent
      ? [parent.authorId, ...(await tx.select({ a: fileComment.authorId }).from(fileComment).where(eq(fileComment.parentId, parent.id))).map((x) => x.a)]
      : (await tx.select({ u: fileVersion.uploaderId }).from(fileVersion).where(eq(fileVersion.id, v.id ?? ''))).flatMap((x) => (x.u ? [x.u] : []));
    // ADR 0217: full text, version, marking and – if answers – what was answered
    const page = !parent ? input.anchor?.page : undefined;
    const at = !parent ? input.anchor?.t : undefined;
    const detail = { text: input.body, facts: [['Fassung', String(v.number)], ...(page ? [['Markierung', `Seite ${page}`]] : []), ...(at !== undefined ? [['Zeitpunkt', clock(at)]] : []), ...(parent ? [['Antwort auf', parent.body.slice(0, 300)]] : [])] as [string, string][] };
    await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, fileId, threadId: parent?.id ?? row!.id, kind: parent ? 'reply' : 'comment', actorId: ctx.actor.id, title: f?.name ?? '', excerpt: input.body.slice(0, 140), detail, userIds: to.filter((u): u is string => !!u) });
    await emitComment(tx, ctx, opId, fileId, row!.id, { action: 'file-commented', name: f?.name ?? '', excerpt: input.body.slice(0, 120) });
    return toDto(row!, new Map());
  }
}

/** ADR 0341: 0:42 or 1:02:03 */
export function clock(sec: number): string {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60));
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}

async function own(tx: Tx, id: string, fileId: string) {
  const [r] = await tx.select().from(fileComment).where(and(eq(fileComment.id, id), eq(fileComment.fileId, fileId))).for('update');
  if (!r) throw notFound('Diese Rückmeldung gibt es nicht mehr.');
  return r;
}

export async function update(ctx: Ctx, fileId: string, id: string, input: { opId: string; expectedVersion: number; patch: { body?: string; state?: 'open' | 'resolved' } }) {
  const { opId, ...request } = input;
  return runOperation<FileCommentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.comment.update', request: { id, ...request } }, 200, async (tx) => {
    const r = await own(tx, id, fileId);
    if (r.deletedAt) throw notFound('Diese Rückmeldung gibt es nicht mehr.');
    if (r.version !== input.expectedVersion) throw versionConflict(toDto(r, new Map()));
    const p = input.patch;
    if (p.body !== undefined && r.authorId !== ctx.actor.id) throw forbidden('Ändern kann nur, wer die Rückmeldung geschrieben hat.');
    if (p.state !== undefined) {
      if (r.parentId) throw unprocessable('Geklärt wird die Rückmeldung, nicht eine Antwort.');
      const may = r.authorId === ctx.actor.id || stageOf(ctx.access) === 'edit';
      if (!may) throw forbidden('Klären können die Verfasserin bzw. der Verfasser, und wer „Bearbeiten“ darf.');
    }
    const resolved = p.state === 'resolved';
    const [u] = await tx
      .update(fileComment)
      .set({
        ...(p.body !== undefined ? { body: p.body, editedAt: new Date() } : {}),
        ...(p.state !== undefined ? { state: p.state, resolvedBy: resolved ? ctx.actor.id : null, resolvedAt: resolved ? new Date() : null } : {}),
        version: r.version + 1,
      })
      .where(eq(fileComment.id, id))
      .returning();
    await emitComment(tx, ctx, opId, fileId, id);
    return toDto(u!, new Map());
  });
}

export async function remove(ctx: Ctx, fileId: string, id: string, opId: string) {
  return runOperation<{ removed: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.comment.remove', request: { id } }, 200, async (tx) => {
    const r = await own(tx, id, fileId);
    if (r.authorId !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Löschen können die Verfasserin bzw. der Verfasser und die Projektleitung.');
    if (!r.deletedAt) await tx.update(fileComment).set({ deletedAt: new Date(), version: r.version + 1 }).where(eq(fileComment.id, id));
    await emitComment(tx, ctx, opId, fileId, id);
    return { removed: true as const };
  });
}

// Keep the source area and never put provider metadata into the task or activity log.
export async function fileToTask(ctx: Ctx, fileId: string, input: { opId: string; title: string; listId?: string; safeList?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.task', request: { fileId, ...request } }, 201, async tx => {
    await lockTree(tx, ctx.projectId);
    const source = await getFile(tx, ctx.projectId, fileId, true);
    const areaId = await areaOfFile(tx, fileId);
    if (!source || source.deletedAt || !ctxSees(ctx, areaId)) throw notFound();
    const created = await insertTask(tx, ctx, opId, { origin: 'content', title: input.title, ...(input.listId ? { listId: input.listId } : {}) },
      { areaId, createList: !!input.safeList });
    await tx.insert(fileLink).values({ projectId: ctx.projectId, fileId, taskId: created.id });
    await emitFile(tx, ctx, opId, (await fileDto(tx, ctx.projectId, fileId))!);
    return created;
  });
}

/**
 * “As a task”: Create a task with a verified title and a list, link it to the file and show the feedback on it
 * – an operation, the connection appears on both contents.
 */
export async function toTask(ctx: Ctx, fileId: string, id: string, input: { opId: string; title: string; listId?: string; safeList?: boolean; quote?: string; reply?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<{ task: TaskDto; comment: FileCommentDto }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.comment.task', request: { id, ...request } }, 201, async (tx) => {
    const r = await own(tx, id, fileId);
    if (r.deletedAt) throw notFound('Diese Rückmeldung gibt es nicht mehr.');
    if (r.taskId) throw unprocessable('Aus dieser Rückmeldung gibt es schon eine Aufgabe.');
    const [f] = await tx.select({ name: displayFileName }).from(file).where(eq(file.id, fileId));
    // ADR 0215: marked place must be in the feedback
    if (input.quote && !loose(r.body).includes(loose(input.quote))) throw unprocessable('Die markierte Stelle steht so nicht (mehr) in der Rückmeldung. Bitte neu markieren.', { quote: ['passt nicht'] });
    const description = `Aus der Rückmeldung zu „${f?.name ?? ''}“ (Fassung ${r.versionNumber}):\n\n${input.quote ?? r.body}`;
    const t = await insertTask(tx, ctx, opId, { origin: 'content', title: input.title, ...(input.listId ? { listId: input.listId } : {}), description }, { areaId: await areaOfFile(tx, fileId), createList: !!input.safeList });
    await tx.insert(fileLink).values({ projectId: ctx.projectId, fileId, taskId: t.id }).onConflictDoNothing();
    const [u] = await tx.update(fileComment).set({ taskId: t.id, taskAssigned: false, version: r.version + 1 }).where(eq(fileComment.id, id)).returning();
    await emitComment(tx, ctx, opId, fileId, id);
    if (input.reply) {
      const [p] = await tx.select({ key: schema.project.key }).from(schema.project).where(eq(schema.project.id, ctx.projectId));
      // Answer in the thread – the person of the feedback is notified (returns do not know any mentions)
      await insertComment(tx, ctx, opId, fileId, { id: randomUUID(), body: `Daraus ist eine Aufgabe entstanden: „${t.title}“ (${p?.key ?? ''}-${t.number}).`, parentId: r.parentId ?? r.id });
    }
    // Show link also in the shelf live
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'link.changed', actorId: ctx.actor.id, opId, entityId: fileId, payload: { fileId, taskId: t.id }, area: await areaOfFile(tx, fileId) });
    return { task: t, comment: toDto(u!, new Map([[t.id, { id: t.id, title: t.title, done: false }]])) };
  });
}

/**
 * approval 0.58 F02: feedback of a existing Assign task (or solve the task). Title and description of the task
 * remain unaffected; the relationship (return → task, with version) and file ↔ task arise in one operation.
 * Multiple feedbacks may point to the same task; version protects against parallel changes.
 */
export async function assignTask(ctx: Ctx, fileId: string, id: string, input: { opId: string; expectedVersion: number; taskId: string | null }) {
  const { opId, ...request } = input;
  return runOperation<FileCommentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.comment.assign', request: { id, ...request } }, 200, async (tx) => {
    const r = await own(tx, id, fileId);
    if (r.deletedAt) throw notFound('Diese Rückmeldung gibt es nicht mehr.');
    if (r.parentId) throw unprocessable('Zugeordnet wird die Rückmeldung, nicht eine Antwort.');
    if (r.version !== input.expectedVersion) throw versionConflict(toDto(r, new Map()));
    const tasks = new Map<string, { id: string; title: string; done: boolean }>();
    if (input.taskId) {
      const [t] = await tx
        .select({ id: task.id, title: task.title, done: task.completedAt, areaId: task.areaId, archived: task.archivedAt })
        .from(task)
        .where(and(eq(task.id, input.taskId), eq(task.projectId, ctx.projectId)));
      // foreign, erased or not visible look the same
      if (!t || t.archived || !seesTask(ctx.access, { id: t.id, areaId: t.areaId })) throw notFound('Diese Aufgabe gibt es nicht (mehr).');
      tasks.set(t.id, { id: t.id, title: t.title, done: !!t.done });
      if (r.taskId === t.id) return toDto(r, tasks);
      await tx.insert(fileLink).values({ projectId: ctx.projectId, fileId, taskId: t.id }).onConflictDoNothing();
    } else if (!r.taskId) return toDto(r, tasks);
    const [u] = await tx.update(fileComment).set({ taskId: input.taskId, taskAssigned: !!input.taskId, version: r.version + 1 }).where(eq(fileComment.id, id)).returning();
    await emitComment(tx, ctx, opId, fileId, id);
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'link.changed', actorId: ctx.actor.id, opId, entityId: fileId, payload: { fileId, taskId: input.taskId ?? r.taskId }, area: await areaOfFile(tx, fileId) });
    return toDto(u!, tasks);
  });
}

/** F02: Occasions of a task – feedback (roots) pointing to them, only on visible files */
export async function feedbackOfTask(ctx: Pick<Ctx, 'projectId' | 'access'>, taskId: string): Promise<TaskFeedbackDto[]> {
  const rows = await db
    .select({ c: fileComment, name: displayFileName, folderId: file.folderId, areaId: folder.areaId, mime: fileVersion.mime })
    .from(fileComment)
    .innerJoin(file, eq(file.id, fileComment.fileId))
    .leftJoin(folder, eq(folder.id, file.folderId))
    // ADR 0340: the version the feedback refers to (or the current one) – for the preview with the pin
    .leftJoin(fileVersion, eq(fileVersion.id, sql`coalesce(${fileComment.versionId}, ${file.currentVersionId})`))
    .where(and(eq(fileComment.projectId, ctx.projectId), eq(fileComment.taskId, taskId), isNull(fileComment.deletedAt), isNull(fileComment.parentId), isNull(file.deletedAt)))
    .orderBy(asc(fileComment.createdAt));
  return rows
    .filter((r) => ctx.access.sees(r.areaId))
    .map((r) => ({ id: r.c.id, fileId: r.c.fileId, folderId: r.folderId, fileName: r.name, versionNumber: r.c.versionNumber, anchor: r.c.anchor ?? null, versionId: r.c.versionId, mime: r.mime ?? null, excerpt: r.c.body.slice(0, 200), state: r.c.state, authorId: r.c.authorId, createdAt: r.c.createdAt.toISOString() }));
}

/** Personal reading status: File open */
export async function markSeen(ctx: Ctx, fileId: string) {
  await db
    .insert(schema.fileSeen)
    .values({ userId: ctx.actor.id, fileId, projectId: ctx.projectId })
    .onConflictDoUpdate({ target: [schema.fileSeen.userId, schema.fileSeen.fileId], set: { seenAt: new Date() } });
}


/**
 * Approval 0.58 F03: open feedback in the project status – ranked on a par with tasks, approvals and decisions.
 * Count open feedback (without answers) on visible, undeleted files in the selected area; the three files with
 * the most recent open feedback are as lines.
 */
export async function openFeedback(q: Tx | typeof db, projectId: string, access: Access, scope?: AreaScope): Promise<{ n: number; items: { id: string; title: string; folderId: string | null; n: number }[] }> {
  const area = sql`(select ${folder.areaId} from ${folder} where ${folder.id} = ${file.folderId})`;
  const rows = await q
    .select({ id: file.id, title: displayFileName, folderId: file.folderId, n: sql<number>`count(${fileComment.id})::int` })
    .from(file)
    .innerJoin(fileComment, and(eq(fileComment.fileId, file.id), isNull(fileComment.parentId), isNull(fileComment.deletedAt), eq(fileComment.state, 'open')))
    .where(and(eq(file.projectId, projectId), isNull(file.deletedAt), areaCondition(access, area), scopeCondition(scope, area)))
    .groupBy(file.id)
    .orderBy(desc(sql`max(${fileComment.createdAt})`));
  return { n: rows.reduce((s, r) => s + r.n, 0), items: rows.slice(0, 3) };
}
