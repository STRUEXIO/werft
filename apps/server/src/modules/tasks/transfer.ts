import { idsOf, type FV } from '../fields/contacts.js';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import type { TransferPreviewDto, TransferResultDto } from '@werft/contracts';
import { keysBetween } from '@werft/domain';
import { createHash } from 'node:crypto';
import { AppError, forbidden, notFound, projectArchived, unprocessable } from '../../app/errors.js';
import { releaseTasks } from '../time/service.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, seesTask, stageOf, type Access } from '../access/service.js';
import type { SessionUser } from '../../app/context.js';
import { fillBoard } from './service.js';
import { statusesForList } from './repository.js';

/**
 * ADR 0123 (check 0.111 U02): Move tasks and subtasks to another project in the same workspace. Identity
 * remains (same ID, comments, attachments, checklists move with ON UPDATE CASCADE), the key changes (trigger),
 * the old one remains resolvable via `task_moved`. What does not fit in the target (labels, fields,
 * responsible), is in the preview and is not necessary – never silent. Business data (times, budget) remains in
 * the source project, only without task reference. Whole or not at all, maximum 200 tasks per operation.
 */
const { task, taskStatus, taskList, label, taskLabel, taskAssignee, taskGrant, taskDependency, customField, projectMember, area, comment, attachment, checklistItem, fileLink, contentLink, approval, timeEntry, timeTimer, budgetCommitment, budgetExpense, taskFollower, reminder, notification, myDay, fileComment, talkTopic, talkPost, talkMessage, talkDecision, projectPin, project } = schema;

type Q = Tx | typeof db;
export interface TransferCtx {
  actor: SessionUser;
  workspaceId: string;
  projectId: string;
  role: string;
  access: Access;
}
interface Target {
  projectId: string;
  workspaceId: string;
  key: string;
  listId: string;
  listAreaId: string | null;
  access: Access;
  role: string;
}

const lc = (s: string) => s.trim().toLocaleLowerCase('de');

async function plan(q: Q, ctx: TransferCtx, t: Target, rootIds: string[]) {
  const roots = await q.select().from(task).where(and(eq(task.projectId, ctx.projectId), inArray(task.id, rootIds)));
  const blocked: TransferPreviewDto['blocked'] = [];
  // 0.131 (R02): Unknown, Invisible and Archived Look the Same – 404 Without Titles Before Anything Is Counted
  for (const id of rootIds) {
    const r = roots.find((x) => x.id === id);
    if (!r || !seesTask(ctx.access, r) || r.archivedAt) throw notFound('Diese Aufgabe gibt es hier nicht (mehr).');
  }
  for (const r of roots) if (r.parentId) blocked.push({ id: r.id, title: r.title, reason: 'subtask' });
  const top = roots.filter((r) => !blocked.some((b) => b.id === r.id));
  const subs = top.length ? await q.select().from(task).where(and(eq(task.projectId, ctx.projectId), inArray(task.parentId, top.map((r) => r.id)))) : [];
  const all = [...top, ...subs];
  const ids = all.map((r) => r.id);
  if (ids.length) {
    const open = await q.select({ id: approval.targetId }).from(approval).where(and(eq(approval.projectId, ctx.projectId), eq(approval.targetKind, 'task'), inArray(approval.targetId, ids)));
    for (const a of new Set(open.map((x) => x.id))) {
      const r = all.find((x) => x.id === a)!;
      const root = r.parentId ? top.find((x) => x.id === r.parentId)! : r;
      if (!blocked.some((b) => b.id === root.id)) blocked.push({ id: root.id, title: root.title, reason: 'approval' });
    }
  }
  // Status (0.131, R05): Meaning before name – same species with same name, otherwise first same species; “in work” without
  // A name never balances another meaning: no silent closing or reopening.
  const srcStatuses = await q.select().from(taskStatus).where(eq(taskStatus.projectId, ctx.projectId));
  const dstStatuses = await statusesForList(q, t.projectId, t.listId);
  const statusMap = new Map<string, (typeof dstStatuses)[number]>();
  const same = (c: string) => dstStatuses.filter((d) => d.category === c);
  for (const s of srcStatuses) statusMap.set(s.id, same(s.category).find((d) => lc(d.name) === lc(s.name)) ?? same(s.category)[0] ?? dstStatuses.find(d => d.category !== 'done') ?? dstStatuses[0]!);
  // Labels and fields by name
  const srcLabels = await q.select().from(label).where(eq(label.projectId, ctx.projectId));
  const dstLabels = await q.select().from(label).where(eq(label.projectId, t.projectId));
  const used = ids.length ? await q.select().from(taskLabel).where(inArray(taskLabel.taskId, ids)) : [];
  const labelMap = new Map<string, string | null>();
  for (const l of srcLabels) labelMap.set(l.id, dstLabels.find((d) => lc(d.name) === lc(l.name))?.id ?? null);
  const usedLabels = [...new Set(used.map((u) => u.labelId))].map((id) => srcLabels.find((l) => l.id === id)!).filter(Boolean);
  const srcFields = await q.select().from(customField).where(eq(customField.projectId, ctx.projectId));
  const dstFields = await q.select().from(customField).where(eq(customField.projectId, t.projectId));
  const fieldMap = new Map<string, (typeof dstFields)[number] | null>();
  for (const f of srcFields) fieldMap.set(f.id, dstFields.find((d) => (!d.listIds || d.listIds.includes(t.listId)) && lc(d.name) === lc(f.name) && d.kind === f.kind) ?? null);
  const usedFields = srcFields.filter((f) => all.some((r) => r.fields && f.id in r.fields));
  // Responsible: only members of the destination (no guests)
  const members = new Set((await q.select({ u: projectMember.userId, role: projectMember.role }).from(projectMember).where(eq(projectMember.projectId, t.projectId))).filter((m) => m.role !== 'guest').map((m) => m.u));
  // R06: Check values individually – Preview and execution count with the same assignments
  const lostValues: TransferPreviewDto['lostValues'] = [];
  const mapped = new Map<string, Record<string, FV>>();
  const keptFields = new Set<string>();
  const personNames = new Map((await q.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, [...new Set(all.flatMap((r) => Object.entries(r.fields ?? {}).filter(([fid]) => srcFields.find((f) => f.id === fid)?.kind === 'person').flatMap(([, v]) => idsOf(v))))].concat(['00000000-0000-0000-0000-000000000000'])))).map((x) => [x.id, x.name]));
  for (const r of all) {
    const out: Record<string, FV> = {};
    for (const [fid, v] of Object.entries(r.fields ?? {})) {
      const src = srcFields.find((f) => f.id === fid);
      const dst = fieldMap.get(fid);
      if (!src || !dst) continue;
      const m = mapValue(src, dst, v, members);
      if ('value' in m) {
        out[dst.id] = m.value;
        keptFields.add(src.id);
      } else lostValues.push({ task: r.title, field: src.name, value: src.kind === 'select' ? (src.options.find((o) => o.id === v)?.name ?? String(v)) : src.kind === 'person' ? (personNames.get(String(v)) ?? '–') : String(v), reason: m.lost });
    }
    mapped.set(r.id, out);
  }
  const assignees = ids.length ? await q.select().from(taskAssignee).where(inArray(taskAssignee.taskId, ids)) : [];
  const droppedPeople = [...new Set(assignees.filter((a) => !members.has(a.userId)).map((a) => a.userId))];
  const droppedNames = droppedPeople.length ? (await q.select({ name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, droppedPeople))).map((x) => x.name) : [];
  // Further visible? Confidential area (team) → area that more see
  const areaIds = [...new Set([...all.map((r) => r.areaId), t.listAreaId].filter((x): x is string => !!x))];
  const areas = areaIds.length ? await q.select({ id: area.id, visibility: area.visibility }).from(area).where(inArray(area.id, areaIds)) : [];
  const isTeam = (id: string | null) => !!id && areas.find((a) => a.id === id)?.visibility !== 'project'; // Team or private (ADR 0210)
  // N01 (review 0.139.1): also general content – who sees the tasks in the target who did not see them before?
  const before = new Map<string, Access>();
  for (const m of await q.select({ u: projectMember.userId, role: projectMember.role }).from(projectMember).where(eq(projectMember.projectId, ctx.projectId))) before.set(m.u, await accessFor(q, ctx.projectId, m.u, m.role));
  const newReaderIds: string[] = [];
  for (const m of await q.select({ u: projectMember.userId, role: projectMember.role }).from(projectMember).where(eq(projectMember.projectId, t.projectId))) {
    const after = await accessFor(q, t.projectId, m.u, m.role);
    if (!top.some((r) => seesTask(after, { id: r.id, areaId: t.listAreaId }))) continue;
    const was = before.get(m.u);
    if (!was || all.some((r) => !seesTask(was, r))) newReaderIds.push(m.u);
  }
  newReaderIds.sort();
  const wider = newReaderIds.length > 0 || all.some((r) => isTeam(r.areaId) && (!isTeam(t.listAreaId) || r.areaId !== t.listAreaId));
  const count = async (tbl: typeof comment | typeof attachment | typeof checklistItem) => (ids.length ? ((await q.select({ n: sql<number>`count(*)::int` }).from(tbl).where(inArray(tbl.taskId, ids)))[0]?.n ?? 0) : 0);
  const deps = ids.length ? await q.select().from(taskDependency).where(or(inArray(taskDependency.taskId, ids), inArray(taskDependency.dependsOnId, ids))) : [];
  const idSet = new Set(ids);
  const links = ids.length ? await q.select({ n: sql<number>`count(*)::int` }).from(contentLink).where(or(and(eq(contentLink.aKind, 'task'), inArray(contentLink.aId, ids)), and(eq(contentLink.bKind, 'task'), inArray(contentLink.bId, ids)), and(eq(contentLink.aKind, 'comment'), inArray(contentLink.aId, q.select({ id: comment.id }).from(comment).where(inArray(comment.taskId, ids)))), and(eq(contentLink.bKind, 'comment'), inArray(contentLink.bId, q.select({ id: comment.id }).from(comment).where(inArray(comment.taskId, ids)))))) : [{ n: 0 }];
  const files = ids.length ? await q.select({ n: sql<number>`count(*)::int` }).from(fileLink).where(inArray(fileLink.taskId, ids)) : [{ n: 0 }];
  const grants = ids.length ? await q.select({ n: sql<number>`count(*)::int` }).from(taskGrant).where(inArray(taskGrant.taskId, ids)) : [{ n: 0 }];
  const times = ids.length ? await q.select({ n: sql<number>`count(*)::int` }).from(timeEntry).where(inArray(timeEntry.taskId, ids)) : [{ n: 0 }];
  const timers = ids.length ? await q.select({ userId: timeTimer.userId, name: schema.user.name }).from(timeTimer).innerJoin(schema.user, eq(schema.user.id, timeTimer.userId)).where(and(eq(timeTimer.projectId, ctx.projectId), inArray(timeTimer.taskId, ids))) : [];
  const budget = ids.length ? ((await q.select({ n: sql<number>`count(*)::int` }).from(budgetCommitment).where(inArray(budgetCommitment.taskId, ids)))[0]?.n ?? 0) + ((await q.select({ n: sql<number>`count(*)::int` }).from(budgetExpense).where(inArray(budgetExpense.taskId, ids)))[0]?.n ?? 0) : 0;
  const preview: TransferPreviewDto = {
    tasks: top
      .filter((r) => !blocked.some((b) => b.id === r.id))
      .map((r) => {
        const from = srcStatuses.find((s) => s.id === r.statusId)!;
        const to = statusMap.get(r.statusId)!;
        return { id: r.id, title: r.title, subtasks: subs.filter((s) => s.parentId === r.id).length, status: { from: from.name, to: to.name, fromCategory: from.category, toCategory: to.category } };
      }),
    blocked,
    planKey: '',
    wider,
    carried: { subtasks: subs.length, comments: await count(comment), attachments: await count(attachment), checklist: await count(checklistItem) },
    labels: { kept: usedLabels.filter((l) => labelMap.get(l.id)).map((l) => l.name), dropped: usedLabels.filter((l) => !labelMap.get(l.id)).map((l) => l.name) },
    fields: { kept: usedFields.filter((f) => keptFields.has(f.id)).map((f) => f.name), dropped: usedFields.filter((f) => !fieldMap.get(f.id)).map((f) => f.name) },
    lostValues,
    assignees: { kept: assignees.filter((a) => members.has(a.userId)).length, dropped: droppedNames },
    dropped: { dependencies: deps.filter((d) => !(idSet.has(d.taskId) && idSet.has(d.dependsOnId))).length, links: links[0]?.n ?? 0, fileLinks: files[0]?.n ?? 0, guestGrants: grants[0]?.n ?? 0 },
    stays: { timeEntries: times[0]?.n ?? 0, budget },
    runningTimers: { count: timers.length, people: ctx.role === 'lead' ? timers.map((x) => x.name) : null },
    newReaders: newReaderIds.length,
  };
  preview.planKey = createHash('sha256').update(JSON.stringify({ ...preview, planKey: '', readers: newReaderIds })).digest('hex').slice(0, 32);
  return { preview, all, top, subs, statusMap, labelMap, used, fieldMap, srcFields, dstFields, members, assignees, deps, idSet, mapped };
}

/** Target field value: Selection via the option name (unique), person only as a member, otherwise unchanged */
function mapValue(src: typeof schema.customField.$inferSelect, dst: typeof schema.customField.$inferSelect, v: FV, members: Set<string>): { value: FV } | { lost: 'option' | 'ambiguous' | 'person' } {
  if (src.kind === 'select') {
    const name = src.options.find((o) => o.id === v)?.name;
    const hits = dst.options.filter((o) => name && lc(o.name) === lc(name));
    return hits.length === 1 ? { value: hits[0]!.id } : { lost: hits.length > 1 ? 'ambiguous' : 'option' };
  }
  if (src.kind === 'person') {
    // ADR 0239: several people – only members of the target come with
    const keep = idsOf(v).filter((x) => members.has(x));
    if (!keep.length) return { lost: 'person' };
    return { value: dst.multiple ? keep : keep[0]! };
  }
  // ADR 0239: Dates are part of the project
  if (src.kind === 'event') return { lost: 'option' };
  return { value: v };
}

async function target(ctx: TransferCtx, input: { targetProjectId: string; targetListId: string }, q: Q): Promise<Target> {
  if (input.targetProjectId === ctx.projectId) throw unprocessable('Ziel ist dasselbe Projekt – zum Verschieben innerhalb des Projekts die Liste wählen.', { targetProjectId: ['gleich'] });
  const { requireProject } = await import('../projects/policy.js');
  const r = await requireProject(ctx.actor, input.targetProjectId, 'member', q);
  if (r.project.workspaceId !== ctx.workspaceId) throw notFound();
  if (r.project.archivedAt) throw projectArchived();
  if (r.role === 'guest' || stageOf(r.access) !== 'edit') throw forbidden('Im Zielprojekt brauchst du das Recht „Bearbeiten“.');
  const [l] = await q.select().from(taskList).where(and(eq(taskList.id, input.targetListId), eq(taskList.projectId, input.targetProjectId)));
  if (!l || l.archivedAt || !r.access.sees(l.areaId)) throw unprocessable('Diese Liste gibt es im Zielprojekt nicht.', { targetListId: ['unbekannt'] });
  return { projectId: r.project.id, workspaceId: r.project.workspaceId, key: r.project.key, listId: l.id, listAreaId: l.areaId, access: r.access, role: r.role };
}

function requireSource(ctx: TransferCtx) {
  if (ctx.role === 'guest' || stageOf(ctx.access) !== 'edit') throw forbidden('Verschieben braucht das Recht „Bearbeiten“.');
}

export async function previewTransfer(ctx: TransferCtx, input: { taskIds: string[]; targetProjectId: string; targetListId: string }): Promise<TransferPreviewDto> {
  requireSource(ctx);
  const t = await target(ctx, input, db);
  return (await plan(db, ctx, t, input.taskIds)).preview;
}

export async function transferTasks(ctx: TransferCtx, input: { opId: string; taskIds: string[]; targetProjectId: string; targetListId: string; allowWider?: boolean; allowLoss?: boolean; expectedPlan?: string }) {
  requireSource(ctx);
  const { opId, ...request } = input;
  return runOperation<TransferResultDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.transfer', request: { projectId: ctx.projectId, ...request } }, 200, async (tx) => {
    const t = await target(ctx, input, tx);
    // Lock order: tasks of the source, then destination list (order of positions)
    await tx.select({ id: task.id }).from(task).where(and(eq(task.projectId, ctx.projectId), or(inArray(task.id, input.taskIds), inArray(task.parentId, input.taskIds)))).for('update');
    const p = await plan(tx, ctx, t, input.taskIds);
    // Preview and execution count equally; has changed since then, only the new preview show
    if (input.expectedPlan && input.expectedPlan !== p.preview.planKey) throw new AppError(409, 'plan_changed', 'Seit der Vorschau hat sich etwas geändert – bitte die neue Vorschau prüfen.', { current: p.preview });
    if (p.preview.lostValues.length && !input.allowLoss) throw unprocessable('Einige Feldwerte gibt es im Ziel nicht – sie gingen verloren. Bitte ausdrücklich bestätigen.', { allowLoss: ['bestätigen'] });
    if (p.preview.blocked.length) throw unprocessable('Nicht alle Aufgaben lassen sich verschieben – siehe Vorschau.', { taskIds: p.preview.blocked.map((b) => `${b.title}: ${b.reason}`) });
    if (p.preview.wider && !input.allowWider) throw unprocessable('Das Ziel ist für mehr Personen sichtbar als die Quelle. Bitte ausdrücklich bestätigen.', { allowWider: ['bestätigen'] });
    const ids = p.all.map((r) => r.id);
    await tx.delete(schema.taskAgent).where(and(eq(schema.taskAgent.projectId, ctx.projectId), inArray(schema.taskAgent.taskId, ids)));
    await tx.update(schema.agentRun).set({ state: 'cancelled' }).where(and(eq(schema.agentRun.projectId, ctx.projectId), inArray(schema.agentRun.taskId, ids), inArray(schema.agentRun.state, ['queued', 'running', 'waiting', 'review'])));
    const topIds = p.top.map((r) => r.id);
    // What does not apply in the target, solve before (lines relating to source content or people)
    await tx.delete(taskLabel).where(inArray(taskLabel.taskId, ids));
    await tx.delete(taskAssignee).where(inArray(taskAssignee.taskId, ids));
    await tx.delete(taskGrant).where(inArray(taskGrant.taskId, ids));
    await tx.delete(fileLink).where(inArray(fileLink.taskId, ids));
    await tx.delete(taskDependency).where(and(or(inArray(taskDependency.taskId, ids), inArray(taskDependency.dependsOnId, ids)), sql`not (${inArray(taskDependency.taskId, ids)} and ${inArray(taskDependency.dependsOnId, ids)})`));
    await tx.delete(contentLink).where(or(and(eq(contentLink.aKind, 'task'), inArray(contentLink.aId, ids)), and(eq(contentLink.bKind, 'task'), inArray(contentLink.bId, ids)), and(eq(contentLink.aKind, 'comment'), inArray(contentLink.aId, tx.select({ id: comment.id }).from(comment).where(inArray(comment.taskId, ids)))), and(eq(contentLink.bKind, 'comment'), inArray(contentLink.bId, tx.select({ id: comment.id }).from(comment).where(inArray(comment.taskId, ids))))));
    await tx.delete(notification).where(inArray(notification.taskId, ids));
    await tx.delete(taskFollower).where(and(inArray(taskFollower.taskId, ids), p.members.size ? sql`${taskFollower.userId} not in (${sql.join([...p.members].map((m) => sql`${m}`), sql`, `)})` : sql`true`));
    await tx.delete(reminder).where(and(inArray(reminder.taskId, ids), p.members.size ? sql`${reminder.userId} not in (${sql.join([...p.members].map((m) => sql`${m}`), sql`, `)})` : sql`true`));
    await tx.delete(myDay).where(and(inArray(myDay.taskId, ids), p.members.size ? sql`${myDay.userId} not in (${sql.join([...p.members].map((m) => sql`${m}`), sql`, `)})` : sql`true`));
    await tx.delete(projectPin).where(and(eq(projectPin.projectId, ctx.projectId), inArray(projectPin.targetId, ids)));
    // R04: running timers end with draft, times keep the name of the task (business data remains in the source project)
    const [src] = await tx.select({ key: project.key }).from(project).where(eq(project.id, ctx.projectId));
    await releaseTasks(tx, ctx.workspaceId, ctx.projectId, p.all.map((r) => ({ id: r.id, label: `${src!.key}-${r.number} ${r.title}`.slice(0, 300) })), ctx.actor.id, opId);
    await tx.update(budgetCommitment).set({ taskId: null }).where(inArray(budgetCommitment.taskId, ids));
    await tx.update(budgetExpense).set({ taskId: null }).where(inArray(budgetExpense.taskId, ids));
    // ADR 0139: Shares in positions of the source project do not get stuck there
    await tx.delete(schema.budgetAllocation).where(inArray(schema.budgetAllocation.taskId, ids));
    await tx.update(fileComment).set({ taskId: null }).where(inArray(fileComment.taskId, ids));
    for (const tbl of [talkTopic, talkPost, talkMessage, talkDecision]) await tx.update(tbl).set({ taskId: null }).where(inArray(tbl.taskId, ids));
    // Remember old keys (remain resolvable)
    await tx.insert(schema.taskMoved).values(p.all.map((r) => ({ fromProjectId: ctx.projectId, fromNumber: r.number, taskId: r.id, movedBy: ctx.actor.id }))).onConflictDoNothing();
    // Move – an instruction for tasks and subtasks (project self-reference), positions to the end of the list
    const [last] = await tx.select({ position: task.position }).from(task).where(eq(task.listId, t.listId)).orderBy(desc(task.position)).limit(1);
    const pos = keysBetween(last?.position ?? null, null, p.top.length);
    const fields = p.mapped;
    const caseOf = <T>(fn: (r: (typeof p.all)[number]) => T, cast: string) => sql.raw(`case ${p.all.map((r) => `when id = '${r.id}' then ${sqlLit(fn(r))}::${cast}`).join(' ')} end`);
    await tx.execute(sql`update ${task} set
      project_id = ${t.projectId}, list_id = ${t.listId}, section_id = null,
      status_id = ${caseOf((r) => p.statusMap.get(r.statusId)!.id, 'uuid')},
      position = ${caseOf((r) => (r.parentId ? r.position : pos[topIds.indexOf(r.id)]!), 'text')} collate "C",
      fields = ${caseOf((r) => JSON.stringify(fields.get(r.id) ?? {}), 'jsonb')},
      role_key = null, anchor_rule = null, event_binding = null, cover = null, pinned_at = null, board_position = null,
      version = version + 1, updated_at = now()
      where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
    // ADR 0172: Cards taken over at the end of their column in the target project
    await fillBoard(tx, t.projectId);
    // Final data are retained during the project change.
    // Labels and responsible persons in the target
    const labels = p.used.flatMap((u) => (p.labelMap.get(u.labelId) ? [{ projectId: t.projectId, taskId: u.taskId, labelId: p.labelMap.get(u.labelId)! }] : []));
    if (labels.length) await tx.insert(taskLabel).values(labels).onConflictDoNothing();
    const people = p.assignees.filter((a) => p.members.has(a.userId)).map((a) => ({ projectId: t.projectId, taskId: a.taskId, userId: a.userId }));
    if (people.length) await tx.insert(taskAssignee).values(people).onConflictDoNothing();
    // Both projects reload in a targeted manner; history only indicates number (island: no another project name)
    const moved = await tx.select({ id: task.id, number: task.number }).from(task).where(inArray(task.id, topIds));
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'list.merged', actorId: ctx.actor.id, opId, area: null, payload: { projectId: ctx.projectId }, meta: { action: 'tasks-moved-out', name: String(p.top.length) } });
    await emitEvent(tx, { scope: { type: 'project', id: t.projectId }, workspaceId: t.workspaceId, type: 'list.merged', actorId: ctx.actor.id, opId, area: t.listAreaId, payload: { projectId: t.projectId }, meta: { action: 'tasks-moved-in', name: String(p.top.length) } });
    await tx.update(project).set({ lastActivityAt: new Date() }).where(inArray(project.id, [ctx.projectId, t.projectId]));
    return { moved: p.top.length, tasks: moved.map((m) => ({ id: m.id, key: `${t.key}-${m.number}` })) };
  });
}

function sqlLit(v: unknown): string {
  return `'${String(v).replace(/'/g, "''")}'`;
}
