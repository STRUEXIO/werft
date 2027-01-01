import { guestActive } from '../projects/policy.js';
import { signal } from '../automations/signal.js';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { ApprovalDto, ApprovalKind, RegisterDto, RegisterFilter, RegisterItemDto } from '@werft/contracts';
import { forbidden, notFound, unprocessable } from '../../app/errors.js';
import { isLinkGuestEmail } from '@werft/domain';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, areaOf, ctxSees, seesTask, seesTool, toolOfKind, type Access } from '../access/service.js';
import type { AreaScope } from '../areas/service.js';
import { snapshotVersion } from '../docs/service.js';
import { notify } from '../notifications/service.js';
import { registerItems as decisionItems } from '../decisions/service.js';
import { touchActivity } from '../projects/repository.js';
import type { ProjectCtx } from '../tasks/service.js';
import { advanceRun } from './runs.js';

/**
 * Approval (Audit 0.36 Stage C, ADR 0035).Authority: one person asks another to accept a result in a fixed
 * version; the latter accepts or requests changes – with comment and time. No legal signature. Subsequent
 * changes to the content do not change the approval; it is marked as “changed since then”.
 */

const { approval, task, docPage, docVersion, file, fileVersion, talkTopic, talkDecision } = schema;
type Q = Tx | typeof db;
type Row = typeof approval.$inferSelect;
type Ref = { kind: ApprovalKind; id: string };

const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

/** Does this access information see the content? (tasks task-exact, otherwise over the area) */
// ADR 0235: approvals on pages or files only if notes or files are shared for the person
export const sees = (access: Access | undefined, ref: Ref, areaId: string | null) => (ref.kind === 'task' ? seesTask(access, { id: ref.id, areaId }) : seesTool(access, toolOfKind(ref.kind) ?? '') && ctxSees({ access }, areaId));

/** Is there the content (not deleted) – with area, title, current version and folder */
/** Single reference: same visual inspection as on the original contents. */
export async function reference(q: Q, projectId: string, id: string, access?: Access) {
  const [row] = await q.select().from(approval).where(and(eq(approval.projectId, projectId), eq(approval.id, id)));
  if (!row) return null;
  const cur = await target(q, projectId, { kind: row.targetKind, id: row.targetId });
  if (!cur || !sees(access, { kind: row.targetKind, id: row.targetId }, cur.areaId)) return null;
  return { row, cur };
}

export async function target(q: Q, projectId: string, ref: Ref) {
  const at = await areaOf(q, ref.kind, ref.id);
  if (!at || at.projectId !== projectId) return null;
  if (ref.kind === 'task') {
    const [t] = await q.select({ title: task.title, archivedAt: task.archivedAt, contentChangedAt: task.contentChangedAt, parentId: task.parentId }).from(task).where(eq(task.id, ref.id));
    if (!t || t.archivedAt) return null;
    // W-R04 (ADR 0173): only approval-relevant content counts – status, position, responsible person not
    return { areaId: at.areaId, title: t.title, versionId: null as string | null, versionNumber: null as number | null, changedAt: t.contentChangedAt, folderId: null as string | null };
  }
  if (ref.kind === 'page') {
    const [p] = await q.select({ title: docPage.title, archivedAt: docPage.archivedAt, updatedAt: docPage.updatedAt }).from(docPage).where(eq(docPage.id, ref.id));
    if (!p || p.archivedAt) return null;
    const [v] = await q.select({ id: docVersion.id, number: docVersion.number }).from(docVersion).where(eq(docVersion.pageId, ref.id)).orderBy(desc(docVersion.number)).limit(1);
    return { areaId: at.areaId, title: p.title, versionId: v?.id ?? null, versionNumber: v?.number ?? null, changedAt: p.updatedAt, folderId: null };
  }
  const [f] = await q.select({ name: file.name, deletedAt: file.deletedAt, cur: file.currentVersionId, folderId: file.folderId }).from(file).where(eq(file.id, ref.id));
  if (!f || f.deletedAt) return null;
  const [v] = f.cur ? await q.select({ id: fileVersion.id, number: fileVersion.number }).from(fileVersion).where(eq(fileVersion.id, f.cur)) : [];
  return { areaId: at.areaId, title: f.name, versionId: v?.id ?? null, versionNumber: v?.number ?? null, changedAt: null as Date | null, folderId: f.folderId };
}

/**
 * Changed since the request? File: other current version; note: newer content; task: content relevant to
 * approval later changed (`content_changed_at`, W-R04).
 */
export function changedSince(r: Pick<Row, 'targetKind' | 'versionId' | 'createdAt'>, cur: Awaited<ReturnType<typeof target>>): boolean {
  if (!cur) return false;
  if (r.targetKind === 'file') return cur.versionId !== r.versionId;
  // Task (W-R04): Content status in database time – strictly after the request
  if (r.targetKind === 'task') return !!cur.changedAt && cur.changedAt.getTime() > r.createdAt.getTime();
  // Note: the version is created with the request (small tolerance)
  return !!cur.changedAt && cur.changedAt.getTime() > r.createdAt.getTime() + 1000;
}

export async function toDtos(q: Q, rows: Row[]): Promise<ApprovalDto[]> {
  const out: ApprovalDto[] = [];
  const cache = new Map<string, Awaited<ReturnType<typeof target>>>();
  for (const r of rows) {
    const key = `${r.targetKind}:${r.targetId}`;
    if (!cache.has(key)) cache.set(key, await target(q, r.projectId, { kind: r.targetKind, id: r.targetId }));
    const cur = cache.get(key)!;
    out.push({
      id: r.id,
      projectId: r.projectId,
      kind: r.targetKind,
      targetId: r.targetId,
      title: r.title,
      versionId: r.versionId,
      versionNumber: r.versionNumber,
      requestedBy: r.requestedBy,
      approverId: r.approverId,
      message: r.message,
      dueDate: r.dueDate,
      state: r.state,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      comment: r.comment,
      createdAt: r.createdAt.toISOString(),
      changedSince: changedSince(r, cur),
      folderId: cur?.folderId ?? null,
      runId: r.runId,
      stepIndex: r.stepIndex,
    });
  }
  return out;
}

export const refsFor = (r: Pick<Row, 'targetKind' | 'targetId'>) => ({
  taskId: r.targetKind === 'task' ? r.targetId : null,
  pageId: r.targetKind === 'page' ? r.targetId : null,
  fileId: r.targetKind === 'file' ? r.targetId : null,
});

export async function emitApproval(tx: Tx, ctx: ProjectCtx, opId: string, row: Row, areaId: string | null, action: 'approval-requested' | 'approval-approved' | 'approval-changes' | 'approval-withdrawn') {
  const [dto] = await toDtos(tx, [row]);
  await emitEvent(tx, {
    scope: scopeOf(ctx.projectId),
    workspaceId: ctx.workspaceId,
    type: 'approval.changed',
    actorId: ctx.actor.id,
    opId,
    entityId: row.id,
    payload: dto,
    meta: { action, name: row.title, ...(row.targetKind === 'task' ? { taskId: row.targetId, title: row.title } : {}) },
    area: areaId,
    task: row.targetKind === 'task' ? row.targetId : null,
  });
  await touchActivity(tx, ctx.projectId);
  return dto!;
}

/**
 * Is this person (now) allowed to accept binding? Not the requesting person, only in the project, never link
 * guests (N01), and they have to see the content. `null` = yes, otherwise the reason. rechecked before each new
 * request ADR 0086.
 */
export async function approverProblem(tx: Tx, ctx: { projectId: string; actor: { id: string } }, userId: string, ref: Ref, areaId: string | null): Promise<string | null> {
  if (userId === ctx.actor.id) return 'Abnehmen soll eine andere Person.';
  const theirs = await reviewerAccess(tx, ctx.projectId, userId);
  if (!theirs) return 'Diese Person ist nicht im Projekt.';
  // N01: binding approvals only by identified persons – not by link guests (name self-indicated)
  const [who] = await tx.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, userId));
  if (isLinkGuestEmail(who?.email)) return 'Über einen Projektlink Beigetretene können nicht verbindlich abnehmen – lade die Person als Gast ein.';
  if (!sees(theirs, ref, areaId)) return 'Diese Person sieht den Inhalt nicht. Gib ihn zuerst frei.';
  return null;
}

/** Note: the saved status is saved as a version "To the approval" (route saves the room beforehand). */
export async function requestApproval(
  ctx: ProjectCtx,
  input: { opId: string; id: string; kind: ApprovalKind; targetId: string; approverId: string; message?: string; dueDate?: string | null },
) {
  const { opId, ...request } = input;
  return runOperation<ApprovalDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'approval.request', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    const ref = { kind: input.kind, id: input.targetId };
    const cur = await target(tx, ctx.projectId, ref);
    if (!cur || !sees(ctx.access, ref, cur.areaId)) throw notFound('Diesen Inhalt gibt es nicht (mehr).');
    const [dup] = await tx.select({ id: approval.id }).from(approval).where(eq(approval.id, input.id));
    if (dup) throw unprocessable('Diese ID ist schon vergeben.');
    const problem = await approverProblem(tx, ctx, input.approverId, ref, cur.areaId);
    if (problem) throw unprocessable(problem);
    const [open] = await tx
      .select({ id: approval.id })
      .from(approval)
      .where(and(eq(approval.targetId, input.targetId), eq(approval.approverId, input.approverId), eq(approval.state, 'pending')));
    if (open) throw unprocessable('Diese Person hat dazu schon eine offene Anfrage.');
    let versionId = cur.versionId;
    let versionNumber = cur.versionNumber;
    if (input.kind === 'page') {
      const v = await snapshotVersion(tx, ctx.projectId, input.targetId, ctx.actor.id, 'Zur Abnahme');
      versionId = v.id;
      versionNumber = v.number;
    }
    const [row] = await tx
      .insert(approval)
      .values({
        id: input.id,
        workspaceId: ctx.workspaceId,
        projectId: ctx.projectId,
        targetKind: input.kind,
        targetId: input.targetId,
        title: cur.title,
        versionId,
        versionNumber,
        requestedBy: ctx.actor.id,
        approverId: input.approverId,
        message: input.message || null,
        dueDate: input.dueDate ?? null,
      })
      .returning();
    await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, ...refsFor(row!), kind: 'approval', actorId: ctx.actor.id, title: cur.title, excerpt: null, userIds: [input.approverId] });
    return emitApproval(tx, ctx, opId, row!, cur.areaId, 'approval-requested');
  });
}

async function lock(tx: Tx, projectId: string, id: string) {
  const [row] = await tx.select().from(approval).where(and(eq(approval.projectId, projectId), eq(approval.id, id))).for('update');
  if (!row) throw notFound('Diese Abnahme gibt es nicht.');
  return row;
}

/** Lose weight or ask for changes – only the requested person, exactly once */
export async function decide(ctx: ProjectCtx, id: string, input: { opId: string; decision: 'approved' | 'changes'; comment?: string }) {
  const { opId, ...request } = input;
  return runOperation<ApprovalDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'approval.decide', request: { id, ...request } }, 200, async (tx) => {
    const row = await lock(tx, ctx.projectId, id);
    if (row.approverId !== ctx.actor.id) throw forbidden('Abnehmen kann nur die angefragte Person.');
    if (row.state !== 'pending') throw unprocessable(row.state === 'withdrawn' ? 'Diese Anfrage wurde zurückgezogen.' : 'Diese Abnahme ist schon entschieden.');
    const [u] = await tx.update(approval).set({ state: input.decision, decidedAt: new Date(), comment: input.comment || null }).where(eq(approval.id, id)).returning();
    const at = await areaOf(tx, row.targetKind, row.targetId);
    if (row.requestedBy)
      await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, ...refsFor(row), kind: input.decision === 'approved' ? 'approved' : 'changes', actorId: ctx.actor.id, title: row.title, excerpt: input.comment || null, detail: input.comment ? { text: input.comment } : null, userIds: [row.requestedBy] });
    // ADR 0066: Changes Requested (A06) – Rules Prepare Rework but Never Decide
    if (input.decision === 'changes') await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'approval.changes', target: { kind: 'approval', id }, key: id, actorId: ctx.actor.id });
    const dto = await emitApproval(tx, ctx, opId, u!, at?.areaId ?? null, input.decision === 'approved' ? 'approval-approved' : 'approval-changes');
    // ADR 0086: approval process – Continue stage/run in the same transaction (idempotent, locked)
    if (row.runId) await advanceRun(tx, ctx, opId, row.runId);
    return dto;
  });
}

/** Remove open request – who asked or the project management */
export async function withdraw(ctx: ProjectCtx & { role: string }, id: string, opId: string) {
  return runOperation<ApprovalDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'approval.withdraw', request: { id } }, 200, async (tx) => {
    const row = await lock(tx, ctx.projectId, id);
    if (row.requestedBy !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Zurückziehen kann, wer gefragt hat, oder die Projektleitung.');
    if (row.state !== 'pending') throw unprocessable('Diese Abnahme ist schon entschieden.');
    if (row.runId) throw unprocessable('Diese Anfrage gehört zu einem Freigabeverfahren – zieh den Lauf zurück oder bestimme eine Vertretung.');
    const [u] = await tx.update(approval).set({ state: 'withdrawn', decidedAt: new Date() }).where(eq(approval.id, id)).returning();
    const at = await areaOf(tx, row.targetKind, row.targetId);
    return emitApproval(tx, ctx, opId, u!, at?.areaId ?? null, 'approval-withdrawn');
  });
}

/** Approvals in content, latest first – only if the person sees the content */
export async function forTarget(projectId: string, ref: Ref, access?: Access): Promise<ApprovalDto[] | null> {
  const at = await areaOf(db, ref.kind, ref.id);
  if (!at || at.projectId !== projectId || !sees(access, ref, at.areaId)) return null;
  const rows = await db
    .select()
    .from(approval)
    .where(and(eq(approval.projectId, projectId), eq(approval.targetKind, ref.kind), eq(approval.targetId, ref.id)))
    .orderBy(desc(approval.createdAt), desc(approval.id))
    .limit(100);
  return toDtos(db, rows);
}

export async function projectIdOf(id: string): Promise<string | null> {
  const [r] = await db.select({ p: approval.projectId }).from(approval).where(eq(approval.id, id));
  return r?.p ?? null;
}

/**
 * Stage C for “Needs attention”: open approvals, the content of which the person sees and which is in the
 * selected area. A few lines per project – checked for each content (as everywhere about `areaOf`).
 */
export async function pending(q: Q, projectId: string, access?: Access, scope?: AreaScope, approverId?: string) {
  const rows = await q
    .select()
    .from(approval)
    .where(and(eq(approval.projectId, projectId), eq(approval.state, 'pending'), approverId ? eq(approval.approverId, approverId) : undefined))
    .orderBy(approval.createdAt)
    .limit(200);
  const visible: { row: Row; folderId: string | null }[] = [];
  for (const r of rows) {
    const ref = { kind: r.targetKind, id: r.targetId };
    const cur = await target(q, projectId, ref);
    if (!cur || !sees(access, ref, cur.areaId)) continue;
    if (scope !== undefined && (scope === null ? cur.areaId !== null : !cur.areaId || !scope.includes(cur.areaId))) continue;
    visible.push({ row: r, folderId: cur.folderId });
  }
  return {
    n: visible.length,
    items: visible.slice(0, 3).map(({ row, folderId }) => ({ id: row.id, kind: row.targetKind, targetId: row.targetId, title: row.title, approverId: row.approverId, folderId })),
  };
}

/* ---------- release register (W 4), ADR 0071 ---------- */

/**
 * Register of all approvals and conversation decisions of a project – only what the person sees (same
 * examinations as on the content), counters only about visible things. No own data model: reads `approval`,
 * `talk_topic`, `talk_decision`. approvals of deleted content remain as proof (`gone`) as long as their area is
 * visible.
 */
export async function register(projectId: string, viewerId: string, filter: RegisterFilter, access?: Access, scope?: AreaScope): Promise<RegisterDto> {
  const inScope = (areaId: string | null) => scope === undefined || (scope === null ? areaId === null : !!areaId && scope.includes(areaId));
  const items: RegisterItemDto[] = [];
  const rows = await db.select().from(approval).where(eq(approval.projectId, projectId)).orderBy(desc(approval.createdAt)).limit(500);
  const cache = new Map<string, { at: Awaited<ReturnType<typeof areaOf>>; cur: Awaited<ReturnType<typeof target>> }>();
  for (const r of rows) {
    const ref = { kind: r.targetKind, id: r.targetId };
    const key = `${ref.kind}:${ref.id}`;
    if (!cache.has(key)) cache.set(key, { at: await areaOf(db, ref.kind, ref.id), cur: await target(db, projectId, ref) });
    const { at, cur } = cache.get(key)!;
    if (!at || at.projectId !== projectId || !sees(access, ref, at.areaId) || !inScope(at.areaId)) continue;
    items.push({
      key: `a:${r.id}`,
      type: 'approval',
      id: r.id,
      state: r.state,
      title: r.title,
      target: { kind: r.targetKind, id: r.targetId, folderId: cur?.folderId ?? null, gone: !cur },
      versionNumber: r.versionNumber,
      changedSince: changedSince(r, cur),
      responsibleId: r.approverId,
      requestedBy: r.requestedBy,
      dueDate: r.dueDate,
      text: r.comment,
      earlier: 0,
      at: (r.decidedAt ?? r.createdAt).toISOString(),
    });
  }
  // Conversation decisions: the latest for each topic; “decision necessary” without decision = open
  const topics = await db
    .select({ id: talkTopic.id, title: talkTopic.title, areaId: talkTopic.areaId, needed: talkTopic.decisionNeeded, resolvedAt: talkTopic.resolvedAt, createdAt: talkTopic.createdAt })
    .from(talkTopic)
    .where(and(eq(talkTopic.projectId, projectId), isNull(talkTopic.deletedAt)));
  const decisions = await db.select().from(talkDecision).where(eq(talkDecision.projectId, projectId)).orderBy(desc(talkDecision.createdAt));
  const byTopic = new Map<string, (typeof decisions)[number][]>();
  for (const d of decisions) byTopic.set(d.topicId, [...(byTopic.get(d.topicId) ?? []), d]);
  for (const tp of topics) {
    if (!seesTool(access, 'talk') || !ctxSees({ access }, tp.areaId) || !inScope(tp.areaId)) continue;
    const list = byTopic.get(tp.id) ?? [];
    const last = list[0];
    if (!last && !(tp.needed && !tp.resolvedAt)) continue;
    items.push({
      key: `t:${tp.id}`,
      type: 'decision',
      id: last?.id ?? tp.id,
      state: last ? 'decided' : 'open',
      title: tp.title,
      target: { kind: 'topic', id: tp.id, folderId: null, gone: false },
      versionNumber: null,
      changedSince: false,
      responsibleId: last?.decidedBy ?? null,
      requestedBy: null,
      dueDate: null,
      text: last?.text ?? null,
      earlier: Math.max(0, list.length - 1),
      at: (last?.createdAt ?? tp.createdAt).toISOString(),
    });
  }
  // ADR 0077: Decision requests (without topic-double origin: the topic remains as a conversation decision)
  items.push(...(await decisionItems(projectId, viewerId, access, scope)));
  const isOpen = (x: RegisterItemDto) => x.state === 'pending' || x.state === 'open' || x.state === 'draft';
  const mine = (x: RegisterItemDto) => (x.type === 'approval' && x.state === 'pending' && x.responsibleId === viewerId) || (x.target.kind === 'decision' && x.state === 'open' && x.responsibleId === viewerId);
  const pick = { mine, open: isOpen, decided: (x: RegisterItemDto) => !isOpen(x) } satisfies Record<RegisterFilter, (x: RegisterItemDto) => boolean>;
  const chosen = items.filter(pick[filter]);
  chosen.sort(
    filter === 'decided'
      ? (a, b) => b.at.localeCompare(a.at)
      : (a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.at.localeCompare(b.at),
  );
  return { filter, counts: { mine: items.filter(mine).length, open: items.filter(isOpen).length, decided: items.filter(pick.decided).length }, items: chosen.slice(0, 300) };
}

export async function reviewerAccess(q: Tx | typeof db, projectId: string, userId: string) {
  const { projectMember: pm, workspaceMember: wm, project, user } = schema;
  const [m] = await q.select({ role: pm.role, guestUntil: pm.guestUntil, settings: project.settings })
    .from(pm).innerJoin(project, eq(project.id, pm.projectId))
    .innerJoin(wm, and(eq(wm.workspaceId, project.workspaceId), eq(wm.userId, pm.userId)))
    .innerJoin(user, eq(user.id, pm.userId))
    .where(and(eq(pm.projectId, projectId), eq(pm.userId, userId), eq(wm.suspended, false), eq(user.loginBlocked, false)));
  return m && guestActive(m, m) ? accessFor(q, projectId, userId, m.role) : null;
}
