import { descriptionText, copyDescription, mentionsIn, serializeDescription, validDescription, type DescriptionNode } from '@werft/domain';
import { validateDescriptionImages } from '../attachments/service.js';
import { validMentions } from '../comments/service.js';
import { hasActiveSignalRule, signal } from '../automations/signal.js';
import { remapWorkflowRules } from '../automations/workflow.js';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DEPENDENCIES_MAX, type DependenciesDto, type TaskOrigin } from '@werft/contracts';
import { currentRequest } from '../../platform/request.js';
import { automationScope } from '../../platform/automationScope.js';
import type { ActivityMeta, StatusRemovalDto, StatusRemovalResultDto, TransitionProblemDto, CreateTaskInput, CustomFieldDto, MoveTaskInput, SetFieldValuesInput, TaskDto, TaskListDto, TaskStatusDto, UpdateTaskInput } from '@werft/contracts';
import { fields as fieldsOf } from '../fields/repository.js';
import { checkContactValue, contactIdsOf, idsOf, isProjectMember, syncContactRoles, valueOf, withoutContactValues, type FV } from '../fields/contacts.js';
import { checkEventValue } from '../fields/events.js';
import { allowsContacts, allowsMembers, FIELD_PERSONS_MAX } from '@werft/domain';
import { follow, followCreatedTasks, followersOf, notify } from '../notifications/service.js';
import { assertArea, assertPrivateTarget } from '../areas/service.js';
import { accessFor, ctxSeesStructure, seesStructure, emitAccessChanged, retagEvents, seesTask, type Access } from '../access/service.js';
import type { StatusCategory } from '@werft/domain';
import { addDays, fromAnchor, daysBetween, DAY_PATTERN, DEFAULT_STATUSES, isPlausibleDay, keyBetween, nextTaskRepeat, todayIn, type TaskRepeatOccurrence, keysBetween, PositionCollisionError } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { AppError, noSafeList, notFound, unprocessable, unsafeTarget, versionConflict } from '../../app/errors.js';
import { createHash, randomUUID } from 'node:crypto';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, emitEvents, type EmitInput } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { touchActivity } from '../projects/repository.js';
import * as repo from './repository.js';
import { blockedText, guardTransition, problemsFor } from './transitions.js';
import { addLinkTx } from '../links/service.js';
import { calendarOfProject } from '../workspaces/calendar.js';
import type { TaskEventBinding } from './schema.js';
import { t } from '../../platform/i18n/index.js';

const { task, taskList, taskStatus, taskAssignee, projectMember } = schema;

/** Context of a change: rights have already checked the route (requireProject) */
export interface ProjectCtx {
  actor: SessionUser;
  workspaceId: string;
  projectId: string;
  /** Access area of the acting person (P15); missing only for internal processes */
  access?: Access;
}

const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

/** `meta` = entry in the course (package P6); without `meta` the event remains pure live comparison */
export async function emitTask(tx: Tx, ctx: ProjectCtx, opId: string | null, dto: TaskDto, meta?: ActivityMeta | null, insertedArea?: string | null) {
  // INSERT RETURNING includes the trigger-assigned area. Null is a known project-wide area.
  const area = insertedArea === undefined ? await areaOfTask(tx, dto.id) : insertedArea;
  await emitEvent(tx, taskEvent(ctx, opId, dto, area, meta));
  await touchActivity(tx, ctx.projectId);
}

function taskEvent(ctx: ProjectCtx, opId: string | null, dto: TaskDto, area: string | null, meta?: ActivityMeta | null): EmitInput {
  return {
    scope: scopeOf(ctx.projectId),
    workspaceId: ctx.workspaceId,
    type: 'task.changed',
    actorId: ctx.actor.id,
    opId,
    entityId: dto.id,
    payload: dto,
    meta: meta ? { taskId: dto.id, title: dto.title, ...meta } : null,
    area, task: dto.id,
  };
}

/** Area of a task (run from its list by trigger) */
export async function areaOfTask(q: Tx | typeof db, taskId: string): Promise<string | null> {
  const [r] = await q.select({ areaId: task.areaId }).from(task).where(eq(task.id, taskId));
  return r?.areaId ?? null;
}

export async function reload(tx: Tx, ctx: ProjectCtx, taskId: string): Promise<TaskDto> {
  return (await repo.getTaskDto(tx, ctx.projectId, taskId))!;
}

/**
 * P21/ADR 0063: Does a change affect a guest or member with a task view (only assigned or individual tasks)?
 * then his view must be recalculated (`access.changed`) – otherwise a new/assigned task would remain invisible
 * to him.
 */
async function touchesScopedGuest(tx: Tx, projectId: string, userIds: string[], parentId?: string | null): Promise<boolean> {
  if (userIds.length) {
    const [g] = await tx
      .select({ u: projectMember.userId })
      .from(projectMember)
      .where(and(eq(projectMember.projectId, projectId), inArray(projectMember.userId, userIds), eq(projectMember.guestOnlyAssigned, true)))
      .limit(1);
    if (g) return true;
  }
  if (parentId) {
    const rows = await tx.execute<{ x: number }>(sql`select 1 as x where exists (select 1 from ${schema.taskGrant} g where g.task_id = ${parentId})
      or exists (select 1 from ${projectMember} m join ${task} t on t.id = ${parentId}
        where m.project_id = ${projectId} and m.guest_only_assigned
          and ((m.scope_created and t.created_by = m.user_id) or exists (select 1 from ${taskAssignee} a where a.task_id = t.id and a.user_id = m.user_id)))`);
    if (rows.length) return true;
  }
  return false;
}

/** Only project members can be responsible */
async function assertMembers(tx: Tx, projectId: string, userIds: string[], areaId: string | null, taskId?: string) {
  if (!userIds.length) return;
  const rows = await tx
    .select({ userId: projectMember.userId, role: projectMember.role })
    .from(projectMember)
    .where(and(eq(projectMember.projectId, projectId), inArray(projectMember.userId, userIds)));
  if (rows.length !== new Set(userIds).size) throw unprocessable('Zuständig können nur Mitglieder des Projekts sein.', { assigneeIds: ['kein Projektmitglied'] });
  // Access area (P15): responsible only for those who see the task
  for (const r of rows) {
    // area visible – or (P21) the task is released to the guest individually
    const a = await accessFor(tx, projectId, r.userId, r.role);
    if (!seesStructure(a, areaId) && !(taskId && seesTask(a, { id: taskId, areaId }))) throw unprocessable('Zuständig können nur Personen sein, die diesen Bereich sehen.', { assigneeIds: ['kein Zugang'] });
  }
}

/** ADR 0315: of the given people, those who may be responsible in this area (project members who see it) */
export async function assignableIn(tx: Tx, projectId: string, userIds: string[], areaId: string | null): Promise<string[]> {
  if (!userIds.length) return [];
  const rows = await tx.select({ userId: projectMember.userId, role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, projectId), inArray(projectMember.userId, userIds)));
  const ok: string[] = [];
  for (const r of rows) if (seesStructure(await accessFor(tx, projectId, r.userId, r.role), areaId)) ok.push(r.userId);
  return ok;
}

/** New projects: an (invisible) first list and three statuses (Rule R6 – no selection with one entry) */
export async function initProjectStructure(tx: Tx, workspaceId: string, projectId: string): Promise<void> {
  await tx.insert(taskList).values({ workspaceId, projectId, name: null, position: keyBetween(null, null) });
  const keys = keysBetween(null, null, DEFAULT_STATUSES.length);
  await tx.insert(taskStatus).values(DEFAULT_STATUSES.map((s, i) => ({ workspaceId, projectId, name: t(s.name), category: s.category, position: keys[i]! })));
}

/** Target list: specified (must be visible) or the first list that the person sees */
async function targetList(tx: Tx, ctx: ProjectCtx, listId: string | undefined, from?: DerivedFrom, opId?: string) {
  const projectId = ctx.projectId;
  if (from && from.areaId !== null) return safeList(tx, ctx, listId, from, opId ?? null);
  let list = listId ? await repo.getList(tx, projectId, listId, true) : await repo.defaultList(tx, projectId);
  if (list && !ctxSeesStructure(ctx, list.areaId)) {
    const visible = listId ? undefined : (await repo.lists(tx, projectId)).find((l) => ctxSeesStructure(ctx, l.areaId));
    list = visible ? await repo.getList(tx, projectId, visible.id) : null;
  }
  if (!list) throw notFound('Diese Liste gibt es in diesem Projekt nicht.');
  // Block List: Inserts in the same list run consecutively, positions do not conflict
  if (!listId) {
    list = await repo.getList(tx, projectId, list.id, true);
    if (!list || !ctxSeesStructure(ctx, list.areaId)) throw notFound('Diese Liste gibt es in diesem Projekt nicht.');
  }
  return list;
}

/**
 * ADR 0112: Reason for derivation (date, task, topic, page, file, decision, destination, approval procedure)
 * same Area (more open areas) 422 `unsafe_target`; without list there → 422 `no_safe_list`, except `createList`
 * It's in the same step.
 */
export interface DerivedFrom {
  areaId: string | null;
  createList?: boolean;
}

async function safeList(tx: Tx, ctx: ProjectCtx, listId: string | undefined, from: DerivedFrom, opId: string | null) {
  const projectId = ctx.projectId;
  if (listId) {
    const l = await repo.getList(tx, projectId, listId, true);
    if (!l || !ctxSeesStructure(ctx, l.areaId)) throw notFound('Diese Liste gibt es in diesem Projekt nicht.');
    if (l.areaId !== from.areaId) throw unsafeTarget();
    return l;
  }
  const found = (await repo.lists(tx, projectId)).find((l) => l.areaId === from.areaId && ctxSeesStructure(ctx, l.areaId));
  if (found) return (await repo.getList(tx, projectId, found.id, true))!;
  if (!from.createList) throw noSafeList();
  const [area] = await tx.select({ name: schema.area.name }).from(schema.area).where(and(eq(schema.area.id, from.areaId!), eq(schema.area.projectId, projectId)));
  if (!area) throw notFound('Diesen Bereich gibt es nicht mehr.');
  const all = await repo.lists(tx, projectId);
  const name = `Aufgaben ${area.name}`.slice(0, 80);
  const [row] = await tx.insert(taskList).values({ projectId, workspaceId: ctx.workspaceId, name, areaId: from.areaId, position: keyBetween(all.at(-1)?.position ?? null, null) }).returning();
  const dto = repo.toListDto(row!);
  await emitEvent(tx, { scope: scopeOf(projectId), workspaceId: ctx.workspaceId, type: 'list.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, meta: { action: 'list-created', name }, area: dto.areaId });
  return row!;
}

/* ---------- Tasks ---------- */


/**
 * ADR 0217: Specify a task for the notification mail – list, status, start, date, priority, responsible,
 * milestone, description (name mentions) and attachments (names only).
 */
export async function taskDetail(q: Tx, projectId: string, taskId: string) {
  const s = schema;
  const [t] = await q.select({ t: s.task, list: s.taskList.name, status: s.taskStatus.name }).from(s.task)
    .leftJoin(s.taskList, eq(s.taskList.id, s.task.listId)).leftJoin(s.taskStatus, eq(s.taskStatus.id, s.task.statusId))
    .where(and(eq(s.task.projectId, projectId), eq(s.task.id, taskId)));
  if (!t) return null;
  const members = await q.select({ id: s.user.id, name: s.user.name }).from(s.projectMember).innerJoin(s.user, eq(s.user.id, s.projectMember.userId)).where(eq(s.projectMember.projectId, projectId));
  const names = new Map(members.map((m) => [m.id, m.name]));
  const assignees = (await q.select({ id: s.taskAssignee.userId }).from(s.taskAssignee).where(eq(s.taskAssignee.taskId, taskId))).map((a) => names.get(a.id)).filter((n): n is string => !!n);
  const day = (d: string | null) => (d ? d.split('-').reverse().join('.') : '');
  const facts: [string, string][] = [
    ['Liste', t.list ?? ''], ['Status', t.status ?? ''], ['Beginn', day(t.t.startDate)], ['Termin', day(t.t.dueDate)],
    ['Priorität', t.t.priority ? ({ 1: 'Dringend', 2: 'Hoch', 3: 'Mittel', 4: 'Niedrig' } as Record<number, string>)[t.t.priority] ?? '' : ''],
    ['Zuständig', assignees.join(', ')], ['Meilenstein', t.t.milestone ? 'ja' : ''],
  ];
  const files = await q.select({ name: s.attachment.name, size: s.attachment.size }).from(s.attachment).where(and(eq(s.attachment.taskId, taskId), isNull(s.attachment.deletedAt)));
  const text = (t.t.description ?? '').replace(/<@([A-Za-z0-9_-]{1,100})>/g, (_m, id: string) => `@${names.get(id) ?? 'jemand'}`);
  return { text, facts, files };
}

export async function createTask(ctx: ProjectCtx, input: CreateTaskInput) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.create', request: { projectId: ctx.projectId, ...request } }, 201, (tx) =>
    insertTask(tx, ctx, opId, input),
  );
}

/**
 * ADR 0377: Report “task is created” – with the origin: the indication of the calling module (input, template,
 * repetition...), otherwise a running rule, then an API/MCP access, otherwise “by hand”.
 */
export async function signalCreated(tx: Tx, ctx: { workspaceId: string; projectId: string; actor: { id: string } }, taskId: string, origin?: TaskOrigin) {
  const via = currentRequest()?.via;
  const detail: TaskOrigin = origin ?? ((automationScope.getStore()?.depth ?? 0) > 0 ? 'rule' : via === 'api' || via === 'mcp' ? 'api' : 'manual');
  await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.created', target: { kind: 'task', id: taskId }, key: `created:${taskId}`, actorId: ctx.actor.id, detail });
}

type InsertInput = Omit<CreateTaskInput, 'opId'> & { description?: string | null; descriptionDoc?: DescriptionNode | null; startDate?: string | null; eventBinding?: TaskEventBinding | null; origin?: TaskOrigin };
type ImportTarget = {
  list: Awaited<ReturnType<typeof targetList>>;
  statuses: Map<string, typeof taskStatus.$inferSelect>;
};

/** Resolve and lock one import destination for this transaction only. */
export async function prepareTaskImport(tx: Tx, ctx: ProjectCtx, opId: string, listId: string | undefined, held: { n: number }) {
  // Take the foreign key lock before the workflow locks, in the same order as category changes.
  await tx.execute(sql`select id from project where id = ${ctx.projectId} for key share`);
  const list = await targetList(tx, ctx, listId);
  const rows = await repo.lockListStatuses(tx, list);
  const target: ImportTarget = { list, statuses: new Map(rows.map(row => [row.id, row])) };
  const insert = (input: Omit<InsertInput, 'listId'> & { statusId: string }) =>
    insertTaskRow(tx, ctx, opId, { ...input, listId: list.id }, undefined, held, target);
  async function tryPasteTitles(titles: string[], statusId: string) {
    const status = target.statuses.get(statusId);
    if (!status || status.category === 'done') return null;
    // Keep per-task transition checks and fallback counts when rules exist.
    const { statusRule } = schema;
    const [rule] = await tx.select({ id: statusRule.id }).from(statusRule)
      .where(and(eq(statusRule.projectId, ctx.projectId), eq(statusRule.statusId, statusId))).limit(1);
    if (rule) return null;
    return insertTitles(tx, ctx, opId, list.id, statusId, titles, 'paste');
  }
  return { insert, tryPasteTitles };
}

/**
 * Create a task within an ongoing operation (also for other modules, e.g., “Make a task out of a message”,
 * P13). `description` only for such indications of origin.
 */
export async function insertTask(tx: Tx, ctx: ProjectCtx, opId: string, input: InsertInput, from?: DerivedFrom, held?: { n: number }): Promise<TaskDto> {
  return insertTaskRow(tx, ctx, opId, input, from, held);
}

async function insertTaskRow(tx: Tx, ctx: ProjectCtx, opId: string, input: InsertInput, from?: DerivedFrom, held?: { n: number }, target?: ImportTarget): Promise<TaskDto> {
  {
    // Subtask (one level): belongs to the list of the parent task, without a section
    const parent = input.parentId ? await repo.getTaskRow(tx, ctx.projectId, input.parentId, true) : null;
    if (input.parentId && !parent) throw notFound('Die übergeordnete Aufgabe gibt es nicht mehr.');
    if (parent?.parentId) throw unprocessable('Unteraufgaben haben keine eigenen Unteraufgaben.');
    const list = target?.list ?? await targetList(tx, ctx, parent ? parent.listId : input.listId, parent ? undefined : from, opId);
    const sectionId = parent ? null : (input.sectionId ?? null);
    if (sectionId) {
      const [sec] = await tx.select().from(schema.section).where(and(eq(schema.section.id, sectionId), eq(schema.section.listId, list.id)));
      if (!sec) throw unprocessable('Diesen Abschnitt gibt es in dieser Liste nicht.', { sectionId: ['unbekannt'] });
    }
    let position: string;
    if (input.afterId) {
      const after = await repo.getTaskRow(tx, ctx.projectId, input.afterId);
      if (!after || after.listId !== list.id) throw unprocessable('Die Bezugsaufgabe liegt nicht in dieser Liste.');
      position = keyBetween(after.position, await repo.nextPositionAfter(tx, list.id, after.position));
    } else {
      position = keyBetween(await repo.lastPositionInList(tx, list.id), null);
    }
    // Resolve both explicit and default statuses from the effective workflow of the locked list.
    let status = input.statusId
      ? target ? target.statuses.get(input.statusId)
        : (await repo.statusesForList(tx, ctx.projectId, list.id)).find(column => column.id === input.statusId)
      : await repo.firstStatusOf(tx, ctx.projectId, 'open', list.id);
    if (!status) throw unprocessable('Diesen Status gibt es in dieser Liste nicht.', { statusId: ['unbekannt'] });
    const assignees = [...new Set(input.assigneeIds ?? [])];
    // ADR 0170: Creating directly in the target status checks its prerequisites (predecessor / approval does not yet exist).
    // Import ()`held`: instead of canceling, create and count in the first open state.
    if (input.statusId) {
      const state = { taskId: null, assigneeIds: assignees, dueDate: input.dueDate ?? null, description: input.description ?? null, priority: input.priority ?? null, fields: {} };
      if (held) {
        if ((await problemsFor(tx, ctx.projectId, state, status.id, ctx.access)).some((p) => p.mode === 'block')) {
          status = (await repo.firstStatusOf(tx, ctx.projectId, 'open', list.id))!;
          held.n++;
        }
      } else await guardTransition(tx, ctx, state, status.id, status.name);
    }
    await assertMembers(tx, ctx.projectId, assignees, list.areaId);
    if (input.descriptionDoc && (!validDescription(input.descriptionDoc) || JSON.stringify(input.descriptionDoc).includes('"image"'))) throw unprocessable('Ungültige Beschreibung.');
    const labelIds = [...new Set(input.labelIds ?? [])];
    if (labelIds.length) {
      const known = await tx.select({ id: schema.label.id }).from(schema.label).where(and(eq(schema.label.projectId, ctx.projectId), inArray(schema.label.id, labelIds)));
      if (known.length !== labelIds.length) throw unprocessable('Dieses Label gibt es in diesem Projekt nicht.', { labelIds: ['unbekannt'] });
    }
    const [row] = await tx
      .insert(task)
      .values({
        workspaceId: ctx.workspaceId,
        projectId: ctx.projectId,
        listId: list.id,
        sectionId,
        parentId: parent?.id ?? null,
        title: input.title,
        // ADR 0273: imported rich text (no images, checked by validDescription); plain text follows from it
        description: input.descriptionDoc ? descriptionText(input.descriptionDoc) || null : (input.description ?? null),
        descriptionDoc: input.descriptionDoc ?? null,
        eventBinding: input.eventBinding ?? null,
        statusId: status.id,
        // 0.166 (W-R02): new card is at the bottom of its board column
        boardPosition: parent ? null : await endOfColumn(tx, ctx.projectId, status.id),
        completedAt: status.category === 'done' ? new Date() : null,
        dueDate: input.dueDate ?? null,
        dueTime: input.dueDate && input.dueTime ? input.dueTime : null,
        // Import (0.63): Start only if it is not due
        startDate: input.startDate && !(input.dueDate && input.startDate > input.dueDate) ? input.startDate : null,
        priority: input.priority ?? null,
        position,
        createdBy: ctx.actor.id,
      })
      .returning();
    if (assignees.length) await tx.insert(taskAssignee).values(assignees.map((userId) => ({ projectId: ctx.projectId, taskId: row!.id, userId })));
    if (labelIds.length) await tx.insert(schema.taskLabel).values(labelIds.map((labelId) => ({ projectId: ctx.projectId, taskId: row!.id, labelId })));
    await follow(tx, ctx.projectId, row!.id, [ctx.actor.id, ...assignees]);
    if (input.myDay) await tx.insert(schema.myDay).values({ userId: ctx.actor.id, projectId: ctx.projectId, taskId: row!.id }).onConflictDoNothing();
    // notify excludes the actor. Avoid building a full notification for self-assignment.
    if (assignees.some(id => id !== ctx.actor.id)) await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: row!.id, kind: 'assigned', actorId: ctx.actor.id, title: input.title, detail: await taskDetail(tx, ctx.projectId, row!.id), userIds: assignees });
    const dto = await repo.insertedTaskDto(tx, row!, assignees, labelIds);
    await emitTask(tx, ctx, opId, dto, { action: 'created' }, row!.areaId);
    await signalCreated(tx, ctx, row!.id, input.origin);
    if (parent) await emitParentCounts(tx, ctx, opId, parent.id);
    if (await touchesScopedGuest(tx, ctx.projectId, [ctx.actor.id, ...assignees], parent?.id)) await emitAccessChanged(tx, ctx, opId);
    return dto;
  }
}

/**
 * Create subtask within an ongoing operation (upgrade checklist point, packet P8). The higher-level task must
 * already be locked; the caller sends the counter.
 */
export async function insertSubtask(tx: Tx, ctx: ProjectCtx, opId: string, parentId: string, input: { title: string; done: boolean }): Promise<TaskDto> {
  const parent = await repo.getTaskRow(tx, ctx.projectId, parentId, true);
  if (!parent) throw notFound('Die übergeordnete Aufgabe gibt es nicht mehr.');
  if (parent.parentId) throw unprocessable('Unteraufgaben haben keine eigenen Unteraufgaben.');
  await repo.getList(tx, ctx.projectId, parent.listId, true);
  const status = (await repo.firstStatusOf(tx, ctx.projectId, input.done ? 'done' : 'open', parent.listId)) ?? await repo.firstStatusOf(tx, ctx.projectId, 'open', parent.listId);
  const [row] = await tx
    .insert(task)
    .values({
      workspaceId: ctx.workspaceId,
      projectId: ctx.projectId,
      listId: parent.listId,
      sectionId: null,
      parentId: parent.id,
      title: input.title,
      statusId: status!.id,
      completedAt: input.done ? new Date() : null,
      position: keyBetween(await repo.lastPositionInList(tx, parent.listId), null),
      createdBy: ctx.actor.id,
    })
    .returning();
  await follow(tx, ctx.projectId, row!.id, [ctx.actor.id]);
  const dto = await reload(tx, ctx, row!.id);
  await emitTask(tx, ctx, opId, dto, { action: 'created' }, row!.areaId);
  await signalCreated(tx, ctx, row!.id);
  if (await touchesScopedGuest(tx, ctx.projectId, [ctx.actor.id], parentId)) await emitAccessChanged(tx, ctx, opId);
  return dto;
}

/**
 * Resend the counter of the higher-level task (subtasks, checklist) – without a new version: Editing subtasks
 * does not mean editing the task itself (no version conflicts).
 */
export async function emitParentCounts(tx: Tx, ctx: ProjectCtx, opId: string | null, taskId: string) {
  const dto = await repo.getTaskDto(tx, ctx.projectId, taskId);
  if (dto) await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'task.changed', actorId: ctx.actor.id, opId, entityId: taskId, payload: dto, area: await areaOfTask(tx, taskId), task: taskId });
}

/** Subtasks of a task, in order (open and completed) */
export async function subtasks(projectId: string, parentId: string): Promise<TaskDto[]> {
  const rows = await db
    .select()
    .from(task)
    .where(and(eq(task.projectId, projectId), eq(task.parentId, parentId), isNull(task.archivedAt)))
    .orderBy(asc(task.position), asc(task.id));
  return repo.taskDtos(db, rows);
}

/** Delta labels (such as responsible): parallel changes of different people do not overwrite each other */
export async function changeLabels(ctx: ProjectCtx, taskId: string, input: { opId: string; add: string[]; remove: string[] }) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.labels', request: { taskId, ...request } }, 200, async (tx) => {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    const add = [...new Set(input.add)].filter((l) => !input.remove.includes(l));
    let added: string[] = [];
    if (add.length) {
      const known = await tx.select({ id: schema.label.id }).from(schema.label).where(and(eq(schema.label.projectId, ctx.projectId), inArray(schema.label.id, add)));
      if (known.length !== add.length) throw unprocessable('Dieses Label gibt es in diesem Projekt nicht.', { add: ['unbekannt'] });
      added = (await tx.insert(schema.taskLabel).values(add.map((labelId) => ({ projectId: ctx.projectId, taskId, labelId }))).onConflictDoNothing().returning({ id: schema.taskLabel.labelId })).map((x) => x.id);
    }
    const removed = input.remove.length ? (await tx.delete(schema.taskLabel).where(and(eq(schema.taskLabel.taskId, taskId), inArray(schema.taskLabel.labelId, input.remove))).returning({ id: schema.taskLabel.labelId })).map((x) => x.id) : [];
    await tx.update(task).set({ version: row.version + 1, updatedAt: new Date() }).where(eq(task.id, taskId));
    const dto = await reload(tx, ctx, taskId);
    await emitTask(tx, ctx, opId, dto, { action: 'updated', fields: ['labels'] });
    // ADR 0377: Added/removed label – per label, only if genuinely changed
    for (const l of added) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.labeled', target: { kind: 'task', id: taskId }, key: `${taskId}:+${l}:${dto.version}`, detail: l, actorId: ctx.actor.id });
    for (const l of removed) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.unlabeled', target: { kind: 'task', id: taskId }, key: `${taskId}:-${l}:${dto.version}`, detail: l, actorId: ctx.actor.id });
    return dto;
  });
}

/**
 * Set your custom fields (P18) as delta: only the fields passed change; zero emptys. Each species checks its
 * value – selecting only known values, person only project members with access, date only plausible days.
 */
export async function setFieldValues(ctx: ProjectCtx, taskId: string, input: SetFieldValuesInput) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.fields', request: { taskId, ...request } }, 200, (tx) => setFieldValuesTx(tx, ctx, opId, taskId, input.set));
}

/** ADR 0305: the same inside a running operation (e.g. a task created from a form submission) */
export async function setFieldValuesTx(tx: Tx, ctx: ProjectCtx, opId: string, taskId: string, set: SetFieldValuesInput['set']): Promise<TaskDto> {
  const input = { set };
  {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    const defs = new Map((await fieldsOf(tx, ctx.projectId)).map((f) => [f.id, f]));
    const next = { ...(row.fields ?? {}) };
    const changed: string[] = [];
    for (const [id, raw] of Object.entries(input.set)) {
      const f = defs.get(id);
      if (!f) throw unprocessable('Dieses Feld gibt es in diesem Projekt nicht.', { [id]: ['unbekannt'] });
      if (f.listIds && !f.listIds.includes(row.listId) && row.fields?.[id] === undefined && raw !== null) throw unprocessable('Dieses Feld wird in dieser Liste nicht verwendet.');
      const value = await fieldValue(tx, ctx, f, raw, row.areaId);
      if (value === null) delete next[id];
      else next[id] = value;
      if (JSON.stringify(row.fields?.[id]) !== JSON.stringify(next[id])) changed.push(`custom:${f.name}`);
    }
    await tx.update(task).set({ fields: next, version: row.version + 1, updatedAt: new Date(), contentChangedAt: sql`now()` }).where(eq(task.id, taskId));
    // ADR 0238: Contact fields are also participating roles
    for (const id of Object.keys(input.set)) {
      const f = defs.get(id)!;
      if (f.kind === 'person' && allowsContacts(f.source) && JSON.stringify(row.fields?.[id]) !== JSON.stringify(next[id])) await syncContactRoles(tx, ctx, opId, f, taskId, row.areaId, await contactIdsOf(tx, ctx.projectId, idsOf(next[id])));
    }
    const dto = await reload(tx, ctx, taskId);
    await emitTask(tx, ctx, opId, dto, changed.length ? { action: 'updated', fields: changed } : null);
    // ADR 0377: own field changed – per field, only if real change
    for (const id of Object.keys(input.set)) if (JSON.stringify(row.fields?.[id]) !== JSON.stringify(next[id])) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.fieldChanged', target: { kind: 'task', id: taskId }, key: `${taskId}:f:${id}:${dto.version}`, detail: id, actorId: ctx.actor.id });
    return dto;
  }
}

async function fieldValue(tx: Tx, ctx: ProjectCtx, f: CustomFieldDto, raw: FV | null, areaId: string | null): Promise<FV | null> {
  if (raw === null) return null;
  if (Array.isArray(raw) && !(f.kind === 'person' && f.multiple)) throw unprocessable(`„${f.name}“ nimmt nur einen Wert.`, { [f.id]: ['ungültig'] });
  const bad = (msg: string) => unprocessable(msg, { [f.id]: ['ungültig'] });
  switch (f.kind) {
    case 'text': {
      if (typeof raw !== 'string') throw bad(`„${f.name}“ erwartet Text.`);
      return raw.trim() ? raw.trim() : null;
    }
    case 'number':
      if (typeof raw !== 'number' || !Number.isFinite(raw) || Math.abs(raw) >= 1e12) throw bad(`„${f.name}“ erwartet eine Zahl.`);
      return raw;
    case 'date':
      if (typeof raw !== 'string' || !DAY_PATTERN.test(raw) || !isPlausibleDay(raw)) throw bad(`„${f.name}“ erwartet ein Datum.`);
      return raw;
    case 'select':
      if (typeof raw !== 'string' || !f.options.some((o) => o.id === raw)) throw bad(`Diesen Wert gibt es bei „${f.name}“ nicht.`);
      return raw;
    case 'person': {
      // ADR 0239: several people as a list (without duplicates, order remains); empty = no value
      const ids = [...new Set(Array.isArray(raw) ? raw : [raw])];
      if (ids.some((x) => typeof x !== 'string')) throw bad(`„${f.name}“ erwartet eine Person.`);
      if (ids.length > FIELD_PERSONS_MAX) throw bad(`„${f.name}“ nimmt höchstens ${FIELD_PERSONS_MAX} Personen.`);
      for (const id of ids as string[]) {
        // ADR 0238: depending on the source Member or person without account (contact)
        if (allowsContacts(f.source) && (!allowsMembers(f.source) || !(await isProjectMember(tx, ctx.projectId, id)))) await checkContactValue(tx, ctx, f, id);
        else await assertMembers(tx, ctx.projectId, [id], areaId);
      }
      return valueOf(ids as string[], !!f.multiple);
    }
    // ADR 0239: Reference to a date of the project
    case 'event':
      return checkEventValue(tx, ctx, f, raw);
    case 'checkbox':
      if (typeof raw !== 'boolean') throw bad(`„${f.name}“ erwartet Ja oder Nein.`);
      return raw ? true : null;
  }
}

/** Multi-line insert: all titles in an operation, order is preserved */
export async function createTasksBulk(ctx: ProjectCtx, input: { opId: string; titles: string[]; listId?: string }) {
  const { opId, ...request } = input;
  return runOperation<{ items: TaskDto[] }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.bulk', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    const list = await targetList(tx, ctx, input.listId);
    const open = await repo.firstStatusOf(tx, ctx.projectId, 'open', list.id);
    return { items: await insertTitles(tx, ctx, opId, list.id, open!.id, input.titles, 'bulk') };
  });
}

// Prepare positions before the first insert takes the transactional project number counter.
async function insertTitles(tx: Tx, ctx: ProjectCtx, opId: string, listId: string, statusId: string, titles: string[], source: 'paste' | 'bulk') {
  const keys = keysBetween(await repo.lastPositionInList(tx, listId), null, titles.length);
  const boardKeys = keysBetween(await maxBoard(tx, ctx.projectId, statusId), null, titles.length);
  const rows = await tx
    .insert(task)
    .values(titles.map((title, i) => ({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, listId, title, statusId, position: keys[i]!, boardPosition: boardKeys[i]!, createdBy: ctx.actor.id })))
    .returning();
  // The number trigger runs in input order. RETURNING itself has no ordering guarantee.
  rows.sort((a, b) => a.number - b.number);
  // The BEFORE INSERT trigger has already populated the area on every returned row.
  const items = await Promise.all(rows.map(row => repo.insertedTaskDto(tx, row, [], [])));
  const events = items.map((dto, i) => taskEvent(ctx, opId, dto, rows[i]!.areaId, { action: 'created' }));
  const scoped = source === 'paste' && await touchesScopedGuest(tx, ctx.projectId, [ctx.actor.id]);
  if (scoped || await hasActiveSignalRule(tx, ctx.projectId, 'task.created')) {
    // Preserve per-task ordering when other work can be interleaved with creation events.
    for (const [i, row] of rows.entries()) {
      await follow(tx, ctx.projectId, row.id, [ctx.actor.id]);
      await emitEvent(tx, events[i]!);
      await signalCreated(tx, ctx, row.id, source === 'paste' ? 'manual' : undefined);
      if (scoped) await emitAccessChanged(tx, ctx, opId);
    }
  } else {
    await followCreatedTasks(tx, ctx.projectId, rows.map(row => row.id), ctx.actor.id);
    await emitEvents(tx, events);
  }
  // Defer the project activity write until all per-task work is complete.
  if (items.length) await touchActivity(tx, ctx.projectId);
  return items;
}

// A delayed undo can cross exactly one automatic move, never a user edit.
function canUndoMove(row: typeof task.$inferSelect, expectedVersion: number) {
  return row.completedAt && row.completionMove?.to === row.statusId &&
    row.completionMove.version === row.version && expectedVersion + 1 === row.version;
}

async function previousColumn(tx: Tx, row: typeof task.$inferSelect) {
  if (!row.completedAt || row.completionMove?.to !== row.statusId) return null;
  const columns = await repo.statusesForList(tx, row.projectId, row.listId);
  return columns.find(c => c.id === row.completionMove?.from && c.category !== 'done')
    ?? columns.find(c => c.category === 'open') ?? columns.find(c => c.category !== 'done') ?? null;
}

export async function updateTask(ctx: ProjectCtx, taskId: string, input: UpdateTaskInput, completionRule = false) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.update', request: { taskId, ...request } }, 200, (tx) => updateTaskTx(tx, ctx, taskId, input, opId, { completionRule }));
}

/** Change of a task in an ongoing operation (also for compound paths such as “next step”) */
export async function updateTaskTx(tx: Tx, ctx: ProjectCtx, taskId: string, input: Omit<UpdateTaskInput, 'opId'>, opId: string, extra?: { boardPosition?: string; completionRule?: boolean }) {
  {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    if (row.version !== input.expectedVersion && !(input.patch.completed === false &&
      Object.keys(input.patch).length === 1 && canUndoMove(row, input.expectedVersion))) throw versionConflict(await reload(tx, ctx, taskId));
    const p = input.patch;
    const next: Partial<typeof task.$inferInsert> = { version: row.version + 1, updatedAt: new Date() };
    if (p.title !== undefined) next.title = p.title;
    if (p.description !== undefined) { next.description = p.description; next.descriptionDoc = null; }
    if (p.descriptionDoc !== undefined) {
      if (p.description !== undefined) throw unprocessable('Beschreibung nur in einem Format senden.');
      await validateDescriptionImages(tx, ctx, taskId, p.descriptionDoc);
      next.descriptionDoc = p.descriptionDoc;
      next.description = p.descriptionDoc ? descriptionText(p.descriptionDoc) || null : null;
    }
    // W-R04 (ADR 0173): approval-relevant content – only real changes to the title/description count
    if ((p.title !== undefined && p.title !== row.title) || (next.description !== undefined && next.description !== row.description) || (next.descriptionDoc !== undefined && (next.descriptionDoc ? serializeDescription(next.descriptionDoc) : null) !== (row.descriptionDoc ? serializeDescription(row.descriptionDoc) : null))) next.contentChangedAt = sql`now()` as unknown as Date;
    if (p.priority !== undefined) next.priority = p.priority;
    if (p.startDate !== undefined) next.startDate = p.startDate;
    if (p.dueDate !== undefined) next.dueDate = p.dueDate;
    // ADR 0370: Time only with due date; Delete due date Delete the time
    if (p.dueTime !== undefined) {
      if (p.dueTime && !(p.dueDate !== undefined ? p.dueDate : row.dueDate)) throw unprocessable('Eine Uhrzeit braucht ein Fälligkeitsdatum.', { dueTime: ['ohne Datum'] });
      next.dueTime = p.dueTime;
    }
    if (p.dueDate === null) next.dueTime = null;
    // ADR 0114: manually changed due date releases the date tie (no later override)
    if (p.dueDate !== undefined && row.eventBinding && p.dueDate !== row.dueDate) next.eventBinding = null;
    if (p.milestone !== undefined) next.milestone = p.milestone;
    if (p.repeat !== undefined) next.repeat = p.repeat;
    if (p.accent !== undefined) next.accent = p.accent;
    const start = next.startDate !== undefined ? next.startDate : row.startDate;
    const due = next.dueDate !== undefined ? next.dueDate : row.dueDate;
    if (start && due && start > due) throw unprocessable('Der Start liegt nach der Fälligkeit.', { startDate: ['nach Fälligkeit'] });

    // Closure is independent of the column. A hook moves only by a configured automation.
    let status = null as Awaited<ReturnType<typeof repo.getStatus>>;
    const currentStatus = await repo.getStatus(tx, ctx.projectId, row.statusId);
    if (p.statusId !== undefined) {
      status = (await repo.statusesForList(tx, ctx.projectId, row.listId)).find(s => s.id === p.statusId) ?? null;
      if (!status) throw unprocessable('Diesen Status gibt es in dieser Liste nicht.', { statusId: ['unbekannt'] });
    }
    if (!status && p.completed === false) status = await previousColumn(tx, row);
    if (p.completed === false || (status && status.id !== row.statusId)) next.completionMove = null;
    if (extra?.completionRule && row.completedAt && status?.category === 'done' && currentStatus?.category !== 'done') {
      next.completionMove = { from: row.statusId, to: status.id, version: row.version + 1 };
    }
    if (p.completed !== undefined) next.completedAt = p.completed ? (row.completedAt ?? new Date()) : null;
    // Closure rules also apply to the hook; the column remains independent of this.
    const completion = p.completed === true && !row.completedAt ? await repo.firstStatusOf(tx, ctx.projectId, 'done', row.listId) : null;
    const guardedStatuses = status && status.id !== row.statusId ? [status] : [];
    if (completion && !guardedStatuses.some(s => s.id === completion.id)) guardedStatuses.push(completion);
    let overridden: string | null = null;
    let hint: string | undefined;
    for (const guarded of guardedStatuses) {
      const g = await guardTransition(tx, ctx, { taskId, dueDate: next.dueDate !== undefined ? next.dueDate : row.dueDate, description: next.description !== undefined ? next.description : row.description, priority: next.priority !== undefined ? next.priority : row.priority, fields: row.fields ?? {} }, guarded.id, guarded.name, input.override);
      overridden = g.overridden ?? overridden;
      const hints = g.hints.filter(x => x.mode === 'hint');
      if (hints.length) hint = [hint, `„${guarded.name}“ empfiehlt: ${await blockedText(tx, hints)}.`].filter(Boolean).join(' ');
    }
    if (status) {
      next.statusId = status.id;
      if (p.completed === undefined && status.id !== row.statusId) {
        if (status.category === 'done') next.completedAt = row.completedAt ?? new Date();
        else if (currentStatus?.category === 'done') next.completedAt = null;
      }
      // 0.166 (W-R02): new status = selected position in the board (subject) or at the bottom of the target column
      if (status.id !== row.statusId && !row.parentId) next.boardPosition = extra?.boardPosition ?? (await endOfColumn(tx, ctx.projectId, status.id));
    }
    // P19: the next task arises when you complete it – exactly once ()`repeatSpawned`
    if(p.dueDate!==undefined&&p.repeat===undefined&&row.repeat){const {anchor:_anchor,cursor:_cursor,...rule}=row.repeat;next.repeat=rule;}
    const repeat = next.repeat !== undefined ? next.repeat : row.repeat;
    const spawn = !!repeat && next.completedAt != null && !row.completedAt && !row.repeatSpawned;
    const calendar=spawn?await calendarOfProject(ctx.projectId):null;
    const completionDay=calendar?todayIn(calendar.zone):'';
    const occurrence=spawn?nextTaskRepeat({dueDate:next.dueDate!==undefined?next.dueDate:row.dueDate,repeat},completionDay,calendar!.isHoliday):null;
    if (spawn) next.repeatSpawned = !!occurrence;
    await tx.update(task).set(next).where(eq(task.id, taskId));
    const dto = await reload(tx, ctx, taskId);
    // History: What has really changed
    const fields: string[] = (['title', 'description', 'startDate', 'dueDate', 'dueTime', 'priority', 'milestone', 'accent'] as const).filter((f) => next[f] !== undefined && next[f] !== row[f]);
    if (p.descriptionDoc !== undefined && (p.descriptionDoc ? serializeDescription(p.descriptionDoc) : null) !== (row.descriptionDoc ? serializeDescription(row.descriptionDoc) : null) && !fields.includes('description')) fields.push('description');
    if (next.description !== undefined && next.description !== row.description) {
      const previous = mentionsIn(row.description ?? '');
      const added = (await validMentions(tx, ctx.projectId, next.description ?? '')).filter(id => !previous.includes(id));
      // Notes only to people who are currently allowed to see the task.
      if (added.length) await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId, actorId: ctx.actor.id, title: dto.title, kind: 'mention', detail: await taskDetail(tx, ctx.projectId, taskId), userIds: added });
    }
    if (p.repeat !== undefined && !spawn && JSON.stringify(p.repeat) !== JSON.stringify(row.repeat)) fields.push('repeat');
    const wasDone = !!row.completedAt;
    const isDone = !!dto.completedAt;
    let meta: ActivityMeta | null = null;
    if (isDone && !wasDone) meta = { action: 'completed' };
    else if (!isDone && wasDone) meta = { action: 'reopened' };
    else if (next.statusId && next.statusId !== row.statusId) meta = { action: 'updated', fields: [...fields, 'status'] };
    else if (fields.length) meta = { action: 'updated', fields };
    // Exception of management: with justification in the course
    if (overridden) meta = { action: 'status-override', name: overridden };
    if (isDone && !wasDone) {
      await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId, kind: 'completed', actorId: ctx.actor.id, title: dto.title, detail: await taskDetail(tx, ctx.projectId, taskId), userIds: await followersOf(tx, taskId) });
    }
    await emitTask(tx, ctx, opId, dto, meta);
    if (occurrence) await spawnNext(tx, ctx, opId, { ...row, ...next } as typeof row, occurrence,completionDay);
    if (row.parentId && isDone !== wasDone) await emitParentCounts(tx, ctx, opId, row.parentId);
    if (isDone !== wasDone) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: isDone ? 'task.completed' : 'task.reopened', target: { kind: 'task', id: taskId }, key: `${taskId}:${dto.version}`, actorId: ctx.actor.id });
    if (isDone !== wasDone) await emitDependents(tx, ctx, opId, taskId, isDone);
    // ADR 0127: Task comes into a column (A14) – only if there is a real change
    if (next.statusId && next.statusId !== row.statusId) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.status', target: { kind: 'task', id: taskId }, key: `${taskId}:${next.statusId}:${dto.version}`, detail: next.statusId, actorId: ctx.actor.id });
    // ADR 0377: Leave column, maturity changed
    if (next.statusId && next.statusId !== row.statusId) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.statusLeft', target: { kind: 'task', id: taskId }, key: `${taskId}:-${row.statusId}:${dto.version}`, detail: row.statusId, actorId: ctx.actor.id });
    if (next.dueDate !== undefined && (next.dueDate ?? null) !== (row.dueDate ?? null)) {
      const change = !row.dueDate ? 'set' : !next.dueDate ? 'removed' : 'changed';
      await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.dueChanged', target: { kind: 'task', id: taskId }, key: `${taskId}:due:${dto.version}`, detail: change, actorId: ctx.actor.id });
    }
    // ADR 0066: Milestone Completed (A10)
    if (isDone && !wasDone && (next.milestone ?? row.milestone)) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.milestoneDone', target: { kind: 'task', id: taskId }, key: `${taskId}:${dto.version}`, actorId: ctx.actor.id });
    return hint ? { ...dto, transitionHint: hint } : dto;
  }
}

/**
 * Briefing “Joy of Work” AF12: take back your own work – as a new, tested counter-operation. In a repetition,
 * the resulting next task is taken into account: unchanged → removed (and the repetition sharp again), already
 * processed → remains (never silently delete), the result says it.
 */
export async function reopenTask(ctx: ProjectCtx, taskId: string, input: { opId: string; expectedVersion: number }) {
  const { opId, ...request } = input;
  return runOperation<{ task: TaskDto; successor: 'removed' | 'kept' | null }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.reopen', request: { taskId, ...request } }, 200, async (tx) => {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    if (row.version !== input.expectedVersion && !canUndoMove(row, input.expectedVersion)) throw versionConflict(await reload(tx, ctx, taskId));
    if (!row.completedAt) return { task: await reload(tx, ctx, taskId), successor: null };
    let successor: 'removed' | 'kept' | null = null;
    let repeatSpawned = row.repeatSpawned;
    if (row.repeatSpawned) {
      const [next] = await tx.select().from(task).where(and(eq(task.projectId, ctx.projectId), eq(task.spawnedFrom, taskId), isNull(task.archivedAt)));
      if (next && next.version === 1 && !next.completedAt) {
        await tx.update(task).set({ archivedAt: new Date(), version: next.version + 1 }).where(eq(task.id, next.id));
        await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'task.removed', actorId: ctx.actor.id, opId, entityId: next.id, meta: null, area: next.areaId });
        successor = 'removed';
        repeatSpawned = false;
      } else if (next) successor = 'kept';
    }
    const column = await previousColumn(tx, row);
    if (column) await guardTransition(tx, ctx, { taskId, dueDate: row.dueDate, description: row.description, priority: row.priority, fields: row.fields ?? {} }, column.id, column.name, undefined);
    await tx.update(task).set({ completedAt: null, completionMove: null, repeatSpawned,
      ...(column && { statusId: column.id, boardPosition: row.parentId ? row.boardPosition : await endOfColumn(tx, ctx.projectId, column.id) }), version: row.version + 1, updatedAt: new Date() }).where(eq(task.id, taskId));
    const dto = await reload(tx, ctx, taskId);
    await emitTask(tx, ctx, opId, dto, { action: 'reopened' });
    if (row.parentId) await emitParentCounts(tx, ctx, opId, row.parentId);
    await emitDependents(tx, ctx, opId, taskId, false);
    await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.reopened', target: { kind: 'task', id: taskId }, key: `${taskId}:${dto.version}`, actorId: ctx.actor.id });
    return { task: dto, successor };
  });
}

/**
 * P26: Who is waiting for this task, gets the new counter of open predecessor (without version). If the last
 * open predecessor is completed, the responsible persons of the waiting task will know: "can start now".
 */
async function emitDependents(tx: Tx, ctx: ProjectCtx, opId: string | null, taskId: string, nowDone: boolean) {
  const waiting = await tx
    .select({ id: task.id, title: task.title, completedAt: task.completedAt })
    .from(schema.taskDependency)
    .innerJoin(task, eq(task.id, schema.taskDependency.taskId))
    .where(and(eq(schema.taskDependency.dependsOnId, taskId), isNull(task.archivedAt)));
  for (const w of waiting) {
    const dto = await repo.getTaskDto(tx, ctx.projectId, w.id);
    if (!dto) continue;
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'task.changed', actorId: ctx.actor.id, opId, entityId: w.id, payload: dto, area: await areaOfTask(tx, w.id), task: w.id });
    // ADR 0066: all predecessors completed (A04) – regardless of whether someone is responsible
    if (nowDone && !w.completedAt && dto.blockers === 0) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.unblocked', target: { kind: 'task', id: w.id }, key: `${w.id}:${taskId}:${opId ?? ''}`, actorId: ctx.actor.id });
    if (nowDone && !w.completedAt && dto.blockers === 0 && dto.assigneeIds.length) {
      await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: w.id, kind: 'unblocked', actorId: ctx.actor.id, title: w.title, detail: await taskDetail(tx, ctx.projectId, w.id), userIds: dto.assigneeIds });
    }
  }
}

/**
 * P26: dependencies as delta (“waits”); only tasks in the same project that the person sees; no circles (even
 * via detours); maximum DEPENDENCIES_MAX per task.
 */
export async function changeDependencies(ctx: ProjectCtx, taskId: string, input: { opId: string; add: string[]; remove: string[] }) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.dependencies', request: { taskId, ...request } }, 200, async (tx) => {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    await addDependenciesTx(tx, ctx, taskId, input.add.filter((id) => !input.remove.includes(id)));
    if (input.remove.length) await tx.delete(schema.taskDependency).where(and(eq(schema.taskDependency.taskId, taskId), inArray(schema.taskDependency.dependsOnId, input.remove)));
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.taskDependency).where(eq(schema.taskDependency.taskId, taskId));
    if ((n?.n ?? 0) > DEPENDENCIES_MAX) throw unprocessable(`Eine Aufgabe kann auf höchstens ${DEPENDENCIES_MAX} andere warten.`);
    await tx.update(task).set({ version: row.version + 1, updatedAt: new Date() }).where(eq(task.id, taskId));
    const dto = await reload(tx, ctx, taskId);
    await emitTask(tx, ctx, opId, dto, { action: 'updated', fields: ['dependencies'] });
    return dto;
  });
}

/** Add predecessors inside a running operation (checked: same project, visible, no self, no cycle). Caller emits. */
export async function addDependenciesTx(tx: Tx, ctx: ProjectCtx, taskId: string, ids: string[]) {
  const add = [...new Set(ids)];
  if (add.includes(taskId)) throw unprocessable('Eine Aufgabe kann nicht auf sich selbst warten.', { add: ['selbst'] });
  if (add.length) {
    const known = await tx
      .select({ id: task.id, areaId: task.areaId })
      .from(task)
      .where(and(eq(task.projectId, ctx.projectId), inArray(task.id, add), isNull(task.archivedAt)));
    if (known.length !== add.length || (ctx.access && known.some((k) => !seesTask(ctx.access!, k)))) throw unprocessable('Diese Aufgabe gibt es in diesem Projekt nicht.', { add: ['unbekannt'] });
    // Is one of the new predecessors (via detours) already waiting for this task?
    const [cycle] = await tx.execute<{ id: string }>(sql`
      with recursive chain(id) as (
        select depends_on_id from ${schema.taskDependency} where task_id in (${sql.join(add.map((id) => sql`${id}::uuid`), sql`, `)})
        union select d.depends_on_id from ${schema.taskDependency} d join chain c on d.task_id = c.id
      ) select id from chain where id = ${taskId}::uuid limit 1`);
    if (cycle) throw unprocessable('Das wäre ein Kreis: Die andere Aufgabe wartet schon (über Umwege) auf diese.', { add: ['kreis'] });
    await tx
      .insert(schema.taskDependency)
      .values(add.map((dependsOnId) => ({ projectId: ctx.projectId, taskId, dependsOnId, createdBy: ctx.actor.id })))
      .onConflictDoNothing();
  }
}

/** New node cannot create a circle. Task, edge and both events are confirmed together. */
export async function createRelatedTask(ctx: ProjectCtx, taskId: string, input: import('@werft/contracts').RelatedTaskInput) {
  const { opId, ...request } = input;
  return runOperation<import('@werft/contracts').RelatedTaskResult>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.related-create', request: { taskId, ...request } }, 201, async tx => {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(await reload(tx, ctx, taskId));
    if (input.direction === 'before') {
      const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.taskDependency).where(eq(schema.taskDependency.taskId, taskId));
      if ((n?.n ?? 0) >= DEPENDENCIES_MAX) throw unprocessable(`Eine Aufgabe kann auf höchstens ${DEPENDENCIES_MAX} andere warten.`);
    }
    const created = await insertTask(tx, ctx, opId, { title: input.title, description: input.description, dueDate: input.dueDate, assigneeIds: input.assigneeIds, listId: row.listId, ...(row.parentId ? { parentId: row.parentId } : { sectionId: row.sectionId ?? undefined }), ...(input.direction === 'after' ? { afterId: taskId } : {}) });
    if (input.direction === 'before') {
      const position = keyBetween(await repo.prevPositionBefore(tx, row.listId, row.position, created.id), row.position);
      await tx.update(task).set({ position }).where(eq(task.id, created.id));
    }
    await tx.insert(schema.taskDependency).values({ projectId: ctx.projectId, taskId: input.direction === 'before' ? taskId : created.id, dependsOnId: input.direction === 'before' ? created.id : taskId, createdBy: ctx.actor.id });
    await tx.update(task).set({ version: created.version + 1, updatedAt: new Date() }).where(eq(task.id, created.id));
    await tx.update(task).set({ version: row.version + 1, updatedAt: new Date() }).where(eq(task.id, taskId));
    const current = await reload(tx, ctx, taskId), next = await reload(tx, ctx, created.id);
    await emitTask(tx, ctx, opId, next);
    await emitTask(tx, ctx, opId, current, { action: 'updated', fields: ['dependencies'] });
    return { task: current, created: next };
  });
}

/** P26: Dependencies of a task in both directions – only visible tasks */
export async function dependencies(ctx: ProjectCtx, taskId: string): Promise<DependenciesDto> {
  const cols = { id: task.id, number: task.number, title: task.title, completedAt: task.completedAt, startDate: task.startDate, dueDate: task.dueDate, areaId: task.areaId };
  const map = (rows: { id: string; number: number; title: string; completedAt: Date | null; startDate: string | null; dueDate: string | null; areaId: string | null }[]) =>
    rows
      .filter((r) => !ctx.access || seesTask(ctx.access, r))
      .map((r) => ({ id: r.id, number: r.number, title: r.title, completed: !!r.completedAt, startDate: r.startDate, dueDate: r.dueDate }));
  const waitsFor = await db
    .select(cols)
    .from(schema.taskDependency)
    .innerJoin(task, eq(task.id, schema.taskDependency.dependsOnId))
    .where(and(eq(schema.taskDependency.taskId, taskId), isNull(task.archivedAt)))
    .orderBy(asc(task.number));
  const blocks = await db
    .select(cols)
    .from(schema.taskDependency)
    .innerJoin(task, eq(task.id, schema.taskDependency.taskId))
    .where(and(eq(schema.taskDependency.dependsOnId, taskId), isNull(task.archivedAt)))
    .orderBy(asc(task.number));
  return { waitsFor: map(waitsFor), blocks: map(blocks) };
}

/**
 * Next repetition (P19, ADR 0022): directly under the completed task, open, with title, description, priority,
 * milestone, fields, labels, responsible and checklist (again open); subtasks, comments and attachments not.
 * event from the old event (rhythm remains, missed is skipped) or from today; start moves with.
 */
async function spawnNext(tx: Tx, ctx: ProjectCtx, opId: string, row: typeof task.$inferSelect, occurrence: TaskRepeatOccurrence,completionDay:string) {
  const {dueDate:due,repeat}=occurrence;
  const shift = daysBetween(row.dueDate??completionDay,due);
  const start = row.startDate ? addDays(row.startDate, shift) : null;
  const open = (await repo.firstStatusOf(tx, ctx.projectId, 'open', row.listId))!;
  let position: string;
  try {
    position = keyBetween(row.position, await repo.nextPositionAfter(tx, row.listId, row.position, row.id));
  } catch (err) {
    if (!(err instanceof PositionCollisionError)) throw err;
    position = keyBetween(await repo.lastPositionInList(tx, row.listId), null);
  }
  const [n] = await tx
    .insert(task)
    .values({
      workspaceId: ctx.workspaceId,
      projectId: ctx.projectId,
      listId: row.listId,
      sectionId: row.sectionId,
      parentId: row.parentId,
      title: row.title,
      description: row.descriptionDoc ? descriptionText(copyDescription(row.descriptionDoc)!) : row.description,
      descriptionDoc: copyDescription(row.descriptionDoc),
      statusId: open.id,
      startDate: start && start <= due ? start : null,
      dueDate: due,
      dueTime: row.dueTime,
      priority: row.priority,
      milestone: row.milestone,
      repeat,
      // ADR 0238: Contact fields new per output
      fields: await withoutContactValues(tx, ctx.projectId, row.fields),
      // Recurrences retain independent display metadata; immutable preview bytes may be shared.
      accent: row.accent,
      cover: row.cover,
      position,
      boardPosition: row.parentId ? null : await endOfColumn(tx, ctx.projectId, open.id),
      spawnedFrom: row.id,
      createdBy: ctx.actor.id,
    })
    .returning({ id: task.id });
  const id = n!.id;
  const assignees = (await tx.select({ userId: taskAssignee.userId }).from(taskAssignee).where(eq(taskAssignee.taskId, row.id))).map((r) => r.userId);
  if (assignees.length) await tx.insert(taskAssignee).values(assignees.map((userId) => ({ projectId: ctx.projectId, taskId: id, userId })));
  const labels = await tx.select({ labelId: schema.taskLabel.labelId }).from(schema.taskLabel).where(eq(schema.taskLabel.taskId, row.id));
  if (labels.length) await tx.insert(schema.taskLabel).values(labels.map((l) => ({ projectId: ctx.projectId, taskId: id, labelId: l.labelId })));
  const items = await tx.select().from(schema.checklistItem).where(eq(schema.checklistItem.taskId, row.id));
  if (items.length) await tx.insert(schema.checklistItem).values(items.map((x) => ({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: id, text: x.text, done: false, position: x.position })));
  await follow(tx, ctx.projectId, id, await followersOf(tx, row.id));
  await emitTask(tx, ctx, opId, await reload(tx, ctx, id), { action: 'repeated' });
  await signalCreated(tx, ctx, id, 'recurrence');
  if (await touchesScopedGuest(tx, ctx.projectId, [ctx.actor.id, ...assignees], row.parentId)) await emitAccessChanged(tx, ctx, opId);
}

export async function changeAssignees(ctx: ProjectCtx, taskId: string, input: { opId: string; add: string[]; remove: string[] }, repair?: { runId: string; expectedVersion: number }) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: repair ? 'automation.reassign' : 'task.assignees', request: { taskId, ...request, ...(repair && { ...repair, projectId: ctx.projectId }) } }, 200, async (tx) => {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    const add = [...new Set(input.add)].filter((u) => !input.remove.includes(u));
    await assertMembers(tx, ctx.projectId, add, row.areaId, row.id);
    const before = (await tx.select({ userId: taskAssignee.userId }).from(taskAssignee).where(eq(taskAssignee.taskId, taskId))).map((r) => r.userId);
    if (repair) {
      const { requireProject } = await import('../projects/policy.js');
      const lead = await requireProject(ctx.actor, ctx.projectId, 'lead', tx);
      if (lead.role !== 'lead' || !seesTask(lead.access, row)) throw notFound();
      const [run] = await tx.select().from(schema.automationRun).where(and(eq(schema.automationRun.id, repair.runId),
        eq(schema.automationRun.projectId, ctx.projectId), eq(schema.automationRun.targetId, taskId))).for('update');
      if (!run?.missingAssignment || run.missingAssignment.repairedBy || run.targetKind !== 'task' || run.state !== 'failed') throw notFound();
      if (row.completedAt || row.archivedAt || before.length || row.version !== repair.expectedVersion) throw versionConflict(await reload(tx, ctx, taskId));
      const replacement = add[0];
      if (!replacement || add.length !== 1 || input.remove.length) throw notFound();
      const [eligible] = await tx.select({ role: projectMember.role }).from(projectMember)
        .innerJoin(schema.workspaceMember, and(eq(schema.workspaceMember.workspaceId, ctx.workspaceId), eq(schema.workspaceMember.userId, projectMember.userId)))
        .innerJoin(schema.user, eq(schema.user.id, projectMember.userId))
        .where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, replacement),
          eq(schema.workspaceMember.suspended, false), eq(schema.user.loginBlocked, false))).for('share');
      if (!eligible || eligible.role === 'guest') throw notFound();
      await tx.update(schema.automationRun).set({ missingAssignment: { ...run.missingAssignment, repairedBy: ctx.actor.id, replacement }, updatedAt: new Date() })
        .where(eq(schema.automationRun.id, run.id));
      await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'automation.run', actorId: ctx.actor.id,
        opId, entityId: run.ruleId, payload: { ruleId: run.ruleId } });
    }
    const added = add.filter((u) => !before.includes(u));
    const removed = input.remove.filter((u) => before.includes(u));
    if (add.length) await tx.insert(taskAssignee).values(add.map((userId) => ({ projectId: ctx.projectId, taskId, userId }))).onConflictDoNothing();
    if (input.remove.length) await tx.delete(taskAssignee).where(and(eq(taskAssignee.taskId, taskId), inArray(taskAssignee.userId, input.remove)));
    await tx.update(task).set({ version: row.version + 1, updatedAt: new Date() }).where(eq(task.id, taskId));
    await follow(tx, ctx.projectId, taskId, added);
    if (added.length) await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId, kind: 'assigned', actorId: ctx.actor.id, title: row.title, detail: await taskDetail(tx, ctx.projectId, taskId), userIds: added });
    const dto = await reload(tx, ctx, taskId);
    await emitTask(tx, ctx, opId, dto, added.length || removed.length ? { action: 'assigned', added, removed } : null);
    if (await touchesScopedGuest(tx, ctx.projectId, [...added, ...removed])) await emitAccessChanged(tx, ctx, opId);
    // ADR 0127: someone becomes responsible (A14)
    for (const u of added) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.assigned', target: { kind: 'task', id: taskId }, key: `${taskId}:${u}:${opId}`, detail: u, actorId: ctx.actor.id });
    return dto;
  });
}

/**
 * Move (return contract, briefing p.4): ID, comments and links remain; the position is calculated by the server
 * from the neighbors. Target list must be in the same project (in addition secured by foreign key).
 */
/** 0.166 (W-R02): largest board position of a column (top-level tasks only) */
/**
 * W-R04 (ADR 0173): approval-relevant content on the task changed (checklist text, attachments) – without
 * version, such as the counters.
 */
export async function markContent(tx: Tx, taskId: string) {
  // Database time of the transaction – same clock as `approval.created_at` so that "before/after" is unique
  await tx.update(task).set({ contentChangedAt: sql`now()` }).where(eq(task.id, taskId));
}

async function maxBoard(tx: Tx, projectId: string, statusId: string, exceptId?: string): Promise<string | null> {
  const [r] = await tx
    .select({ m: sql<string | null>`max(${task.boardPosition})` })
    .from(task)
    .where(and(eq(task.projectId, projectId), eq(task.statusId, statusId), isNull(task.parentId), exceptId ? sql`${task.id} <> ${exceptId}` : undefined));
  return r?.m ?? null;
}
/**
 * ADR 0172: Place cards without board position (templates, copies, transfers from other projects) after the
 * ordered ones per column in the list order – after creating in the same transaction, without event (the tasks
 * are new).
 */
export async function fillBoard(tx: Tx, projectId: string) {
  const rows = await tx
    .select({ id: task.id, statusId: task.statusId, lp: schema.taskList.position, lid: schema.taskList.id, p: task.position })
    .from(task)
    .innerJoin(schema.taskList, eq(schema.taskList.id, task.listId))
    .where(and(eq(task.projectId, projectId), isNull(task.parentId), isNull(task.boardPosition)));
  if (!rows.length) return;
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  rows.sort((a, b) => cmp(a.lp, b.lp) || cmp(a.lid, b.lid) || cmp(a.p, b.p) || cmp(a.id, b.id));
  const by = new Map<string, string[]>();
  for (const r of rows) by.set(r.statusId, [...(by.get(r.statusId) ?? []), r.id]);
  for (const [statusId, ids] of by) {
    const keys = keysBetween(await maxBoard(tx, projectId, statusId), null, ids.length);
    const caseOf = sql.raw(`case ${ids.map((id, i) => `when id = '${id}' then '${keys[i]}'`).join(' ')} end`);
    await tx.execute(sql`update ${task} set board_position = (${caseOf}) collate "C" where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
  }
}
export async function endOfColumn(tx: Tx, projectId: string, statusId: string, exceptId?: string): Promise<string> {
  return keyBetween(await maxBoard(tx, projectId, statusId, exceptId), null);
}

/**
 * Board order of a column as in the browser (`boardCompare`): cards arranged by board position, old stock
 * without position then in list order. redistribute in the case of gaps in the old stock or collisions (an
 * event `board.ordered` – browser reload the column).
 */
async function respaceColumn(tx: Tx, ctx: ProjectCtx, opId: string, statusId: string, exceptId: string) {
  const rows = await tx
    .select({ id: task.id, bp: task.boardPosition, lp: schema.taskList.position, lid: schema.taskList.id, p: task.position })
    .from(task)
    .innerJoin(schema.taskList, eq(schema.taskList.id, task.listId))
    .where(and(eq(task.projectId, ctx.projectId), eq(task.statusId, statusId), isNull(task.parentId), sql`${task.id} <> ${exceptId}`));
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  rows.sort((a, b) => (a.bp !== null && b.bp !== null ? cmp(a.bp, b.bp) : a.bp !== null ? -1 : b.bp !== null ? 1 : cmp(a.lp, b.lp) || cmp(a.lid, b.lid) || cmp(a.p, b.p)) || cmp(a.id, b.id));
  const keys = keysBetween(null, null, rows.length);
  const out = new Map<string, string>();
  for (const [i, r] of rows.entries()) {
    out.set(r.id, keys[i]!);
    if (r.bp !== keys[i]) await tx.update(task).set({ boardPosition: keys[i]! }).where(eq(task.id, r.id));
  }
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'board.ordered', actorId: ctx.actor.id, opId, entityId: statusId, payload: { statusId } });
  return out;
}

/**
 * 0.166 (check W-R01/W-R03): File on the board as ONE task – target status (with prerequisites, ADR 0170) and
 * place between `afterId` (above) and `beforeId` (below).
 */
export async function boardMove(ctx: ProjectCtx, taskId: string, input: { opId: string; expectedVersion: number; statusId: string; afterId?: string | null; beforeId?: string | null; override?: { reason: string } }) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.board', request: { taskId, ...request } }, 200, async (tx) => {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(await reload(tx, ctx, taskId));
    if (row.parentId) throw unprocessable('Unteraufgaben stehen nicht im Board.');
    const status = await repo.getStatus(tx, ctx.projectId, input.statusId);
    if (!status) throw unprocessable('Diesen Status gibt es in diesem Projekt nicht.', { statusId: ['unbekannt'] });
    const neighbour = async (id: string | null | undefined) => {
      if (!id || id === taskId) return null;
      const [n] = await tx.select({ id: task.id, statusId: task.statusId, bp: task.boardPosition, parentId: task.parentId }).from(task).where(and(eq(task.projectId, ctx.projectId), eq(task.id, id)));
      // Neighbor now somewhere else: do not guess – without classifying him
      return n && n.statusId === status.id && !n.parentId ? n : null;
    };
    const above = await neighbour(input.afterId);
    const below = await neighbour(input.beforeId);
    let a = above?.bp ?? null;
    let b = below?.bp ?? null;
    // Only one neighbour known (column end/beginning from the person’s point of view): the gap to the next card of the column
    // take – even if this is hidden to the person, otherwise both end up on the same key.
    const edge = async (dir: 'next' | 'prev', k: string) => {
      const [r] = await tx
        .select({ m: dir === 'next' ? sql<string | null>`min(${task.boardPosition})` : sql<string | null>`max(${task.boardPosition})` })
        .from(task)
        .where(and(eq(task.projectId, ctx.projectId), eq(task.statusId, status.id), isNull(task.parentId), sql`${task.id} <> ${taskId}`, dir === 'next' ? sql`${task.boardPosition} > ${k}` : sql`${task.boardPosition} < ${k}`));
      return r?.m ?? null;
    };
    if (above && !below && a !== null) b = await edge('next', a);
    if (below && !above && b !== null) a = await edge('prev', b);
    if ((above && a === null) || (below && b === null) || (a !== null && b !== null && a >= b)) {
      const map = await respaceColumn(tx, ctx, opId, status.id, taskId);
      a = above ? map.get(above.id)! : null;
      b = below ? map.get(below.id)! : null;
    }
    const key = !above && !below ? await endOfColumn(tx, ctx.projectId, status.id, taskId) : keyBetween(a, b);
    if (status.id !== row.statusId) return updateTaskTx(tx, ctx, taskId, { expectedVersion: input.expectedVersion, patch: { statusId: status.id }, ...(input.override ? { override: input.override } : {}) }, opId, { boardPosition: key });
    await tx.update(task).set({ boardPosition: key, version: row.version + 1, updatedAt: new Date() }).where(eq(task.id, taskId));
    const dto = await reload(tx, ctx, taskId);
    await emitTask(tx, ctx, opId, dto, null);
    return dto;
  });
}

/** Changes to the list are completed; the status is consciously assigned in the target sequence. */
async function statusForMove(tx: Tx, ctx: ProjectCtx, row: typeof task.$inferSelect, listId: string, requested?: string, strict = false) {
  const choices = await repo.statusesForList(tx, ctx.projectId, listId);
  const old = await repo.getStatus(tx, ctx.projectId, row.statusId);
  const target = requested ? choices.find(s => s.id === requested) : choices.find(s => s.id === row.statusId) ?? choices.find(s => s.name.toLocaleLowerCase('de') === old?.name.toLocaleLowerCase('de'));
  if (requested && !target) throw unprocessable('Die Zielspalte gehört nicht zu dieser Liste.');
  if (!target && strict) throw new AppError(409, 'list_status_mapping', 'Bitte eine Spalte in der Zielliste auswählen.', { current: { statuses: choices.map(repo.toStatusDto) } });
  const selected = target ?? (row.completedAt ? choices.find(s => s.category === 'done') : undefined) ?? choices.find(s => s.category !== 'done') ?? choices[0];
  if (!selected) throw unprocessable('Die Zielliste hat keine Spalten.');
  if (selected.id !== row.statusId && !row.archivedAt) await guardTransition(tx, ctx, { taskId: row.id, dueDate: row.dueDate, description: row.description, priority: row.priority, fields: row.fields ?? {} }, selected.id, selected.name);
  return selected.id;
}

export async function moveTask(ctx: ProjectCtx, taskId: string, input: MoveTaskInput) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.move', request: { taskId, ...request } }, 200, async (tx) => {
    let list = await repo.getList(tx, ctx.projectId, input.listId, true);
    if (list && input.createListInArea) throw unprocessable('Diese Listen-ID ist schon vergeben.');
    if (!list && input.createListInArea) {
      // Serialise empty-area creation so simultaneous drops cannot create duplicate default lists.
      await tx.select({ id: schema.project.id }).from(schema.project).where(eq(schema.project.id, ctx.projectId)).for('update');
      const areaId = await assertArea(tx, ctx, input.createListInArea.areaId);
      const existing = (await repo.lists(tx, ctx.projectId)).filter(item => item.areaId === areaId);
      if (existing.length) throw unprocessable('In diesem Bereich gibt es inzwischen eine Aufgabenliste. Bitte das Ziel erneut wählen.');
      {
        const created = await insertListTx(tx, ctx, opId, { id: input.listId, name: input.createListInArea.name, areaId });
        list = await repo.getList(tx, ctx.projectId, created.id, true);
      }
    }
    if (!list || !ctxSeesStructure(ctx, list.areaId)) throw notFound('Diese Liste gibt es in diesem Projekt nicht.');
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(await reload(tx, ctx, taskId));
    if (row.parentId && list.id !== row.listId) throw unprocessable('Unteraufgaben bleiben bei ihrer Aufgabe.');
    if (row.areaId !== list.areaId) {
      const kidIds = (await tx.select({ id: task.id }).from(task).where(and(eq(task.projectId, ctx.projectId), eq(task.parentId, taskId)))).map((k) => k.id);
      await assertPrivateTarget(tx, ctx.projectId, list.areaId, [taskId, ...kidIds]);
    }
    // Section: specified → check; otherwise keep in the same list, when changing list without section
    let sectionId = input.sectionId !== undefined ? input.sectionId : list.id === row.listId ? row.sectionId : null;
    if (row.parentId) sectionId = null;
    if (sectionId) {
      const [sec] = await tx.select().from(schema.section).where(and(eq(schema.section.id, sectionId), eq(schema.section.listId, list.id)));
      if (!sec) throw unprocessable('Diesen Abschnitt gibt es in dieser Liste nicht.', { sectionId: ['unbekannt'] });
    }
    const neighbour = async (id: string | null | undefined) => {
      if (!id) return null;
      const n = await repo.getTaskRow(tx, ctx.projectId, id);
      if (!n || n.listId !== list.id || n.id === taskId) throw unprocessable('Die Nachbaraufgabe liegt nicht in der Ziel-Liste.');
      return n;
    };
    const after = await neighbour(input.afterId);
    const before = await neighbour(input.beforeId);
    let position: string;
    try {
      if (after) position = keyBetween(after.position, before?.position ?? (await repo.nextPositionAfter(tx, list.id, after.position, taskId)));
      else if (before) position = keyBetween(await repo.prevPositionBefore(tx, list.id, before.position, taskId), before.position);
      else position = keyBetween(await repo.lastPositionInList(tx, list.id, taskId), null);
    } catch (err) {
      if (!(err instanceof PositionCollisionError)) throw err;
      // Outdated neighbours: to the end instead of silent missorting
      position = keyBetween(await repo.lastPositionInList(tx, list.id, taskId), null);
    }
    const statusId = await statusForMove(tx, ctx, row, list.id, input.targetStatusId, true);
    await tx.update(task).set({ listId: list.id, statusId, boardPosition: statusId === row.statusId ? row.boardPosition : await endOfColumn(tx, ctx.projectId, statusId), sectionId, position, version: row.version + 1, updatedAt: new Date() }).where(eq(task.id, taskId));
    const dto = await reload(tx, ctx, taskId);
    await emitTask(tx, ctx, opId, dto, row.listId !== list.id ? { action: 'moved', list: list.name ?? undefined } : null);
    // Subtasks move into the new list
    if (row.listId !== list.id) {
      const kids = await tx.select().from(task).where(and(eq(task.projectId, ctx.projectId), eq(task.parentId, taskId))).for('update');
      for (const child of kids) {
        const childStatus = await statusForMove(tx, ctx, child, list.id);
        await tx.update(task).set({ listId: list.id, statusId: childStatus, sectionId: null, version: child.version + 1, updatedAt: new Date() }).where(eq(task.id, child.id));
        if (!child.archivedAt) await emitTask(tx, ctx, opId, await reload(tx, ctx, child.id));
      }
      // into another area: who sees only the old one must see it disappear
      if (row.areaId !== list.areaId) {
        await retagEvents(tx, ctx.projectId, [taskId, ...kids.map((k) => k.id)], list.areaId);
        await emitAccessChanged(tx, ctx, opId);
      }
    }
    return dto;
  });
}

/** Delete = archive (recoverable); subtasks go with */
export async function archiveTask(ctx: ProjectCtx, taskId: string, opId: string) {
  return runOperation<{ archived: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.archive', request: { taskId } }, 200, async (tx) => {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    return archiveRow(tx, ctx, opId, row);
  });
}

/** Archiving within an ongoing operation (line is locked) – also for “Import Undo” (0.63) */
export async function archiveRow(tx: Tx, ctx: ProjectCtx, opId: string, row: NonNullable<Awaited<ReturnType<typeof repo.getTaskRow>>>) {
  const taskId = row.id;
  {
    const now = new Date();
    const children = await tx
      .update(task)
      .set({ archivedAt: now, version: row.version + 1 })
      .where(and(eq(task.projectId, ctx.projectId), eq(task.parentId, taskId), isNull(task.archivedAt)))
      .returning({ id: task.id });
    await tx.update(task).set({ archivedAt: now, version: row.version + 1 }).where(eq(task.id, taskId));
    for (const id of [taskId, ...children.map((c) => c.id)]) {
      await emitEvent(tx, {
        scope: scopeOf(ctx.projectId),
        workspaceId: ctx.workspaceId,
        type: 'task.removed',
        actorId: ctx.actor.id,
        opId,
        entityId: id,
        meta: id === taskId ? { action: 'archived', taskId, title: row.title } : null,
        area: row.areaId,
      });
    }
    if (row.parentId) await emitParentCounts(tx, ctx, opId, row.parentId);
    // P26: a deleted predecessor is no longer blocked
    if (!row.completedAt) await emitDependents(tx, ctx, opId, taskId, false);
    await touchActivity(tx, ctx.projectId);
    return { archived: true as const };
  }
}

/**
 * Under-cut for archiving (basic operation "suitable under-cut actions"): restores the task to its old
 * position. If its list is no longer available, it ends up in the first list.
 */
export async function restoreTask(ctx: ProjectCtx, taskId: string, opId: string) {
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.restore', request: { taskId } }, 200, async (tx) => {
    const [row] = await tx.select().from(task).where(and(eq(task.projectId, ctx.projectId), eq(task.id, taskId))).for('update');
    if (!row) throw notFound();
    if (!row.archivedAt) return reload(tx, ctx, taskId);
    const list = (await repo.getList(tx, ctx.projectId, row.listId)) ?? (await repo.lists(tx, ctx.projectId)).find((l) => ctxSeesStructure(ctx, l.areaId));
    if (!list) throw notFound();
    await tx
      .update(task)
      .set({ archivedAt: null, listId: list!.id, statusId: await statusForMove(tx, ctx, row, list.id), sectionId: list!.id === row.listId ? row.sectionId : null, version: row.version + 1, updatedAt: new Date() })
      .where(eq(task.id, taskId));
    // Subtasks that have been archived with her come back with
    const children = await tx.select().from(task)
      .where(and(eq(task.projectId, ctx.projectId), eq(task.parentId, taskId), eq(task.archivedAt, row.archivedAt))).for('update');
    for (const child of children) await tx.update(task).set({ archivedAt: null, listId: list.id, sectionId: null,
      statusId: await statusForMove(tx, ctx, child, list.id), version: child.version + 1 }).where(eq(task.id, child.id));
    const dto = await reload(tx, ctx, taskId);
    await emitTask(tx, ctx, opId, dto, { action: 'restored' });
    for (const c of children) await emitTask(tx, ctx, opId, await reload(tx, ctx, c.id));
    if (row.parentId) await emitParentCounts(tx, ctx, opId, row.parentId);
    if (!row.completedAt) await emitDependents(tx, ctx, opId, taskId, false);
    return dto;
  });
}

/* ---------- List of lists ---------- */

export async function createList(ctx: ProjectCtx, input: { opId: string; id?: string; name: string; areaId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<TaskListDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'list.create', request: { projectId: ctx.projectId, ...request } }, 201, tx => insertListTx(tx, ctx, opId, input));
}

async function insertListTx(tx: Tx, ctx: ProjectCtx, opId: string, input: { id?: string; name: string; areaId?: string | null }) {
    const all = await repo.lists(tx, ctx.projectId);
    const areaId = await assertArea(tx, ctx, input.areaId);
    if (input.id && (await tx.select({ id: taskList.id }).from(taskList).where(eq(taskList.id, input.id))).length) throw unprocessable('Diese Listen-ID ist schon vergeben.');
    const [row] = await tx
      .insert(taskList)
      .values({ ...(input.id ? { id: input.id } : {}), workspaceId: ctx.workspaceId, projectId: ctx.projectId, name: input.name, areaId, position: keyBetween(all.at(-1)?.position ?? null, null) })
      .returning();
    const dto = repo.toListDto(row!);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'list.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, meta: { action: 'list-created', name: input.name }, area: dto.areaId });
    return dto;
}

export async function updateList(ctx: ProjectCtx, listId: string, input: { opId: string; expectedVersion: number; patch: { name?: string; icon?: TaskListDto['icon']; color?: string | null; display?: TaskListDto['display'] } }) {
  const { opId, ...request } = input;
  return runOperation<TaskListDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'list.update', request: { listId, ...request } }, 200, async (tx) => {
    const row = await repo.getList(tx, ctx.projectId, listId, true);
    if (!row) throw notFound('Diese Liste gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toListDto(row));
    const [updated] = await tx
      .update(taskList)
      .set({ icon: input.patch.icon === undefined ? row.icon : input.patch.icon, color: input.patch.color === undefined ? row.color : input.patch.color, name: input.patch.name ?? row.name, display: input.patch.display === undefined ? row.display : input.patch.display, version: row.version + 1 })
      .where(eq(taskList.id, listId))
      .returning();
    const dto = repo.toListDto(updated!);
    await emitList(tx, ctx, opId, dto);
    return dto;
  });
}

/** Assign list to an area (P14; zero = General) – all in the project */
export async function assignListArea(ctx: ProjectCtx, listId: string, input: { opId: string; areaId: string | null }) {
  const { opId, ...request } = input;
  return runOperation<TaskListDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'list.area', request: { listId, ...request } }, 200, async (tx) => {
    const row = await repo.getList(tx, ctx.projectId, listId, true);
    if (!row) throw notFound('Diese Liste gibt es nicht mehr.');
    const areaId = await assertArea(tx, ctx, input.areaId);
    if (row.areaId !== areaId) await assertPrivateTarget(tx, ctx.projectId, areaId, (await tx.select({ id: task.id }).from(task).where(eq(task.listId, listId))).map((t) => t.id));
    // The first list without a name gets one when assigning (otherwise a nameless list would be in the area)
    const [updated] = await tx.update(taskList).set({ areaId, name: row.name ?? t('Aufgaben'), version: row.version + 1 }).where(eq(taskList.id, listId)).returning();
    const dto = repo.toListDto(updated!);
    await emitList(tx, ctx, opId, dto);
    if (row.areaId !== areaId) {
      const tasks = await tx.select({ id: task.id }).from(task).where(eq(task.listId, listId));
      const secs = await tx.select({ id: schema.section.id }).from(schema.section).where(eq(schema.section.listId, listId));
      await retagEvents(tx, ctx.projectId, [listId, ...tasks.map((t) => t.id), ...secs.map((x) => x.id)], areaId);
      await emitAccessChanged(tx, ctx, opId);
    }
    return dto;
  });
}

/** Area resolved: Lists one level up (in the area operation) */
export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx.update(taskList).set({ areaId: to, version: sql`${taskList.version} + 1` }).where(and(eq(taskList.projectId, projectId), eq(taskList.areaId, from)));
}

async function emitList(tx: Tx, ctx: ProjectCtx, opId: string, dto: TaskListDto) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'list.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, area: dto.areaId });
}

/** Position between two neighbors of an ordered set (lists, status); obsolete neighbors → to the end */
function placeBetween<T extends { id: string; position: string }>(all: T[], selfId: string, afterId?: string | null, beforeId?: string | null): string {
  const others = all.filter((x) => x.id !== selfId);
  const find = (id: string | null | undefined) => (id ? others.find((x) => x.id === id) : undefined);
  const after = find(afterId);
  const before = find(beforeId);
  if ((afterId && !after) || (beforeId && !before)) throw unprocessable('Der Nachbar gehört nicht zu diesem Projekt.');
  try {
    if (after) return keyBetween(after.position, before?.position ?? others[others.indexOf(after) + 1]?.position ?? null);
    if (before) return keyBetween(others[others.indexOf(before) - 1]?.position ?? null, before.position);
  } catch (err) {
    if (!(err instanceof PositionCollisionError)) throw err;
  }
  return keyBetween(others.at(-1)?.position ?? null, null);
}

export async function moveList(ctx: ProjectCtx, listId: string, input: { opId: string; expectedVersion: number; afterId?: string | null; beforeId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<TaskListDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'list.move', request: { listId, ...request } }, 200, async (tx) => {
    const row = await repo.getList(tx, ctx.projectId, listId, true);
    if (!row) throw notFound('Diese Liste gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toListDto(row));
    const position = placeBetween(await repo.lists(tx, ctx.projectId), listId, input.afterId, input.beforeId);
    const [updated] = await tx.update(taskList).set({ position, version: row.version + 1 }).where(eq(taskList.id, listId)).returning();
    const dto = repo.toListDto(updated!);
    await emitList(tx, ctx, opId, dto);
    return dto;
  });
}

/**
 * Merge lists (service contract "second list", return route): all tasks of the source - open, completed and
 * archived - move in order to the end of the destination list. IDs, links and comments remain. The empty source
 * is archived, not deleted.
 */
export async function mergeList(ctx: ProjectCtx, listId: string, input: { opId: string; targetListId: string; mapping?: Record<string, string> }) {
  const { opId, ...request } = input;
  return runOperation<{ target: TaskListDto; moved: number }>(
    { scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'list.merge', request: { listId, ...request } },
    200,
    async (tx) => {
      if (listId === input.targetListId) throw unprocessable('Eine Liste kann nicht mit sich selbst zusammengeführt werden.');
      // Fixed blocking sequence (according to ID) against jamming when simultaneously joining
      const [first, second] = [listId, input.targetListId].sort();
      const a = await repo.getList(tx, ctx.projectId, first!, true);
      const b = await repo.getList(tx, ctx.projectId, second!, true);
      // Uniquely assign the ID: if one (another project) is missing, the other may not stand for both
      const found = [a, b].filter((x): x is NonNullable<typeof x> => !!x);
      const source = found.find((x) => x.id === listId);
      const target = found.find((x) => x.id === input.targetListId);
      if (!source || !target || !ctxSeesStructure(ctx, target.areaId)) throw notFound('Diese Liste gibt es nicht mehr.');
      if (source.areaId !== target.areaId) await assertPrivateTarget(tx, ctx.projectId, target.areaId, (await tx.select({ id: task.id }).from(task).where(eq(task.listId, source.id))).map((t) => t.id));
      const rows = await tx
        .select()
        .from(task)
        .where(eq(task.listId, source.id))
        .orderBy(asc(task.position), asc(task.id))
        .for('update');
      const [last] = await tx.select({ position: task.position }).from(task).where(eq(task.listId, target.id)).orderBy(desc(task.position)).limit(1);
      const keys = rows.length ? keysBetween(last?.position ?? null, null, rows.length) : [];
      for (const [i, r] of rows.entries()) {
        const statusId = await statusForMove(tx, ctx, r, target.id, input.mapping?.[r.statusId], true);
        await tx.update(task).set({ listId: target.id, statusId, boardPosition: r.parentId ? null : await endOfColumn(tx, ctx.projectId, statusId), sectionId: null, position: keys[i]!, version: r.version + 1, updatedAt: new Date() }).where(eq(task.id, r.id));
      }
      await tx.update(taskList).set({ archivedAt: new Date(), version: source.version + 1 }).where(eq(taskList.id, source.id));
      // One event instead of one per task: Clients reload structure and tasks
      await emitEvent(tx, {
        scope: scopeOf(ctx.projectId),
        workspaceId: ctx.workspaceId,
        type: 'list.merged',
        actorId: ctx.actor.id,
        opId,
        entityId: source.id,
        payload: { sourceId: source.id, targetId: target.id, moved: rows.length },
        meta: { action: 'list-merged', name: source.name ?? undefined, list: target.name ?? undefined },
        area: target.areaId,
      });
      if (source.areaId !== target.areaId) {
        await retagEvents(tx, ctx.projectId, rows.map((r) => r.id), target.areaId);
        await emitAccessChanged(tx, ctx, opId);
      }
      await touchActivity(tx, ctx.projectId);
      return { target: repo.toListDto(target), moved: rows.length };
    },
  );
}

/* ---------- Status (board columns) ---------- */

/** Own columns start as a copy; existing tasks retain their conclusion and all content. */
export async function configureListWorkflow(ctx: ProjectCtx, listId: string, input: { opId: string; expectedVersion: number; own: boolean; mapping?: Record<string, string> }) {
  return runOperation<TaskListDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'list.workflow', request: { listId, ...input } }, 200, async tx => {
    await tx.execute(sql`select id from project where id = ${ctx.projectId} for update`);
    const list = await repo.getList(tx, ctx.projectId, listId, true);
    if (!list || !ctxSeesStructure(ctx, list.areaId)) throw notFound();
    if (list.version !== input.expectedVersion) throw versionConflict(repo.toListDto(list));
    if (list.ownWorkflow === input.own) return repo.toListDto(list);
    const source = await repo.statusesForList(tx, ctx.projectId, listId);
    const mapping = new Map<string, string>();
    if (input.own) {
      for (const column of source) {
        const id = randomUUID();
        mapping.set(column.id, id);
        await tx.insert(taskStatus).values({ ...column, id, listId, version: 1, createdAt: new Date() });
        const rules = await tx.select().from(schema.statusRule).where(eq(schema.statusRule.statusId, column.id));
        if (rules.length) await tx.insert(schema.statusRule).values(rules.map(r => ({ ...r, id: randomUUID(), statusId: id, version: 1 })));
      }
    } else {
      const targets = await repo.statusesForList(tx, ctx.projectId);
      for (const column of source) {
        const to = targets.find(t => t.id === input.mapping?.[column.id]);
        if (!to) throw unprocessable('Bitte jeder bisherigen Spalte eine Spalte der Projektvorgabe zuordnen.');
        mapping.set(column.id, to.id);
      }
    }
    const rows = await tx.select().from(task).where(eq(task.listId, listId)).for('update');
    for (const row of rows) {
      const statusId = mapping.get(row.statusId)!;
      const target = await repo.getStatus(tx, ctx.projectId, statusId);
      if (!input.own && !row.archivedAt) await guardTransition(tx, ctx, { taskId: row.id, dueDate: row.dueDate, description: row.description, priority: row.priority, fields: row.fields ?? {} }, statusId, target!.name);
      await tx.update(task).set({ statusId, version: row.version + 1 }).where(eq(task.id, row.id));
      if (!row.archivedAt) await emitTask(tx, ctx, input.opId, await reload(tx, ctx, row.id));
    }
    await remapWorkflowRules(tx, ctx, input.opId, listId, input.own, mapping);
    // Remove own columns on the way back; their tasks are already assigned.
    if (!input.own) await tx.delete(taskStatus).where(eq(taskStatus.listId, listId));
    const [updated] = await tx.update(taskList).set({ ownWorkflow: input.own, version: list.version + 1 }).where(eq(taskList.id, listId)).returning();
    const dto = repo.toListDto(updated!);
    await emitList(tx, ctx, input.opId, dto);
    // Structure refresh for columns and rules without distributing their names untargeted.
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, type: 'status.cleared', entityId: listId, payload: {} });
    return dto;
  });
}

async function emitStatus(tx: Tx, ctx: ProjectCtx, opId: string, dto: TaskStatusDto) {
  const area = dto.listId ? (await repo.getList(tx, ctx.projectId, dto.listId))?.areaId ?? null : undefined;
  await emitEvent(tx, { area, scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'status.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto });
}

export async function createStatus(ctx: ProjectCtx, input: { opId: string; name: string; category: StatusCategory; afterId?: string; listId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<TaskStatusDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'status.create', request: { projectId: ctx.projectId, ...request } }, 201, (tx) =>
    insertStatus(tx, ctx, opId, input),
  );
}

/**
 * Create status within an ongoing operation (also for task import, 0.63) `afterId` before the first completed
 * status.
 */
export async function insertStatus(tx: Tx, ctx: ProjectCtx, opId: string, input: { name: string; category: StatusCategory; afterId?: string; listId?: string | null }): Promise<TaskStatusDto> {
  // Change status of a project one after the other (positions do not collide)
  await tx.execute(sql`select id from project where id = ${ctx.projectId} for update`);
  const list = input.listId ? await repo.getList(tx, ctx.projectId, input.listId) : null;
  if (input.listId && (!list || !list.ownWorkflow || !ctxSeesStructure(ctx, list.areaId))) throw notFound('Diese Liste hat keinen eigenen Ablauf.');
  const all = await repo.statusesForList(tx, ctx.projectId, input.listId);
  if (input.category === 'done' && all.some(s => s.category === 'done')) throw unprocessable('Nur eine Spalte kann als erledigt gelten.');
  const firstDone = all.find((s) => s.category === 'done');
  const position = input.afterId
    ? placeBetween(all, '', input.afterId, null)
    : placeBetween(all, '', firstDone ? (all[all.indexOf(firstDone) - 1]?.id ?? null) : (all.at(-1)?.id ?? null), firstDone?.id ?? null);
  const [row] = await tx
    .insert(taskStatus)
    .values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, listId: input.listId ?? null, name: input.name, category: input.category, position })
    .returning();
  const dto = repo.toStatusDto(row!);
  await emitStatus(tx, ctx, opId, dto);
  return dto;
}

export async function updateStatus(ctx: ProjectCtx, statusId: string, input: { opId: string; expectedVersion: number; patch: { name?: string; icon?: import('@werft/domain').SymbolId | null; color?: string | null; wipLimit?: number | null; category?: StatusCategory } }) {
  const { opId, ...request } = input;
  return runOperation<TaskStatusDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'status.update', request: { statusId, ...request } }, 200, async (tx) => {
    if (input.patch.category) await tx.execute(sql`select id from project where id = ${ctx.projectId} for update`);
    const [row] = await tx.select().from(taskStatus).where(and(eq(taskStatus.projectId, ctx.projectId), eq(taskStatus.id, statusId))).for('update');
    if (!row) throw notFound('Diese Spalte gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toStatusDto(row));
    const category = input.patch.category ?? row.category;
    if (category !== row.category) await checkCategoryChange(tx, ctx.projectId, row, category);
    const [updated] = await tx
      .update(taskStatus)
      .set({ icon: input.patch.icon === undefined ? row.icon : input.patch.icon, name: input.patch.name ?? row.name, color: input.patch.color !== undefined ? input.patch.color : row.color, wipLimit: category === 'done' ? null : input.patch.wipLimit !== undefined ? input.patch.wipLimit : row.wipLimit, category, version: row.version + 1 })
      .where(eq(taskStatus.id, statusId))
      .returning();
    const dto = repo.toStatusDto(updated!);
    await emitStatus(tx, ctx, opId, dto);
    return dto;
  });
}

/**
 * ADR 0126 (Review 0.111 U01): Change the meaning of a column. Open ↔ in progress does not affect the completed
 * state. The completed mark is optional and unique for each expiry; existing completion data is retained.
 */
async function checkCategoryChange(tx: Tx, projectId: string, row: { id: string; category: StatusCategory; listId: string | null }, to: StatusCategory) {
  const all = await repo.statusesForList(tx, projectId, row.listId);
  if (to === 'done' && all.some(s => s.id !== row.id && s.category === 'done'))
    throw unprocessable('Nur eine Spalte kann als erledigt gelten. Entferne zuerst die Markierung an der bisherigen Spalte.', { category: ['bereits_erledigt'] });
  // Existing terminating data are retained, and the marking only takes effect at the next explicit change.
}

/** Move the board column within its expiry (P9). */
export async function moveStatus(ctx: ProjectCtx, statusId: string, input: { opId: string; expectedVersion: number; afterId?: string | null; beforeId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<TaskStatusDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'status.move', request: { statusId, ...request } }, 200, async (tx) => {
    await tx.execute(sql`select id from project where id = ${ctx.projectId} for update`);
    const [row] = await tx.select().from(taskStatus).where(and(eq(taskStatus.projectId, ctx.projectId), eq(taskStatus.id, statusId)));
    if (!row) throw notFound('Diese Spalte gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toStatusDto(row));
    const position = placeBetween(await repo.statusesForList(tx, ctx.projectId, row.listId), statusId, input.afterId, input.beforeId);
    const [updated] = await tx.update(taskStatus).set({ position, version: row.version + 1 }).where(eq(taskStatus.id, statusId)).returning();
    const dto = repo.toStatusDto(updated!);
    await emitStatus(tx, ctx, opId, dto);
    return dto;
  });
}

/** Pinned on the project overview (P9) – for everyone in the project; no new version (no editing of the task) */
export async function setPinned(ctx: ProjectCtx, taskId: string, input: { opId: string; on: boolean }) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.pin', request: { taskId, ...request } }, 200, async (tx) => {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    if (!!row.pinnedAt !== input.on) await tx.update(task).set({ pinnedAt: input.on ? new Date() : null }).where(eq(task.id, taskId));
    const dto = await reload(tx, ctx, taskId);
    await emitTask(tx, ctx, opId, dto, input.on !== !!row.pinnedAt ? { action: 'pinned', name: input.on ? 'on' : 'off' } : null);
    return dto;
  });
}

/**
 * Remove status: tasks change to the target status (complete time adjusts to the category); at least one target
 * column remains; a certain meaning is not required.
 */
/**
 * W-R05 (ADR 0173): Remove Column Plan – Target Prerequisites for each task (ADR 0170). Preview and execution
 * are the same; `planKey` binds execution to the preview seen.
 */
async function removalPlan(q: Tx | typeof db, ctx: ProjectCtx, statusId: string, targetStatusId: string, lock = false) {
  const all = await repo.statuses(q, ctx.projectId);
  const self = all.find((s) => s.id === statusId);
  const target = all.find((s) => s.id === targetStatusId);
  if (!self) throw notFound('Diese Spalte gibt es nicht mehr.');
  if (!target || target.id === self.id || (target.listId ?? null) !== (self.listId ?? null)) throw unprocessable('Bitte eine andere Spalte als Ziel wählen.', { targetStatusId: ['ungültig'] });
  const base = q
    .select({ id: task.id, title: task.title, areaId: task.areaId, version: task.version, completedAt: task.completedAt, parentId: task.parentId, archivedAt: task.archivedAt, dueDate: task.dueDate, description: task.description, priority: task.priority, fields: task.fields })
    .from(task)
    .where(eq(task.statusId, statusId))
    .orderBy(sql`${task.boardPosition} nulls last`, asc(task.position), asc(task.id));
  const rows = lock ? await base.for('update') : await base;
  const rules = await q.select().from(schema.statusRule).where(and(eq(schema.statusRule.projectId, ctx.projectId), eq(schema.statusRule.statusId, target.id)));
  const blocked: StatusRemovalDto['blocked'] = [];
  const blockedIds = new Set<string>();
  let exceptionAllowed = true;
  for (const r of rows) {
    // Trash: not visible, no professional transition – wanders without examination with
    if (r.archivedAt || !rules.length) continue;
    const problems = (await problemsFor(q, ctx.projectId, { taskId: r.id, dueDate: r.dueDate, description: r.description, priority: r.priority, fields: r.fields ?? {} }, target.id, ctx.access, rules)).filter((x) => x.mode === 'block');
    if (!problems.length) continue;
    blockedIds.add(r.id);
    if (problems.some((x) => !x.exception || x.kind === 'broken')) exceptionAllowed = false;
    const visible = seesTask(ctx.access, { id: r.id, areaId: r.areaId });
    blocked.push({ id: r.id, title: visible ? r.title : null, problems, reason: await blockedText(q, problems) });
  }
  const live = rows.filter((r) => !r.archivedAt);
  const preview: StatusRemovalDto = { targetStatusId: target.id, allowed: live.length - blocked.length, blocked, exceptionAllowed: blocked.length > 0 && exceptionAllowed, planKey: '' };
  preview.planKey = createHash('sha256').update(JSON.stringify({ t: target.id, rows: rows.map((r) => [r.id, blockedIds.has(r.id)]) })).digest('hex').slice(0, 32);
  return { self, target, all, rows, blockedIds, preview };
}

export async function removeStatusPreview(ctx: ProjectCtx, statusId: string, targetStatusId: string): Promise<StatusRemovalDto> {
  return (await removalPlan(db, ctx, statusId, targetStatusId)).preview;
}

export async function removeStatus(ctx: ProjectCtx, statusId: string, input: { opId: string; targetStatusId: string; mode?: 'all' | 'allowed'; override?: { reason: string }; expectedPlan?: string }) {
  const { opId, ...request } = input;
  return runOperation<StatusRemovalResultDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'status.remove', request: { statusId, ...request } }, 200, async (tx) => {
    await tx.execute(sql`select id from project where id = ${ctx.projectId} for update`);
    const plan = await removalPlan(tx, ctx, statusId, input.targetStatusId, true);
    const { self, target, all, rows, blockedIds, preview } = plan;
    if (input.expectedPlan && input.expectedPlan !== preview.planKey) throw new AppError(409, 'plan_changed', 'Seit der Vorschau hat sich etwas geändert – bitte die neue Vorschau prüfen.', { current: preview });
    const partial = input.mode === 'allowed' && blockedIds.size > 0;
    // No silent bypass through structural change: blocked tasks stop the process (starting state remains)
    if (blockedIds.size && !partial && !input.override) {
      throw new AppError(409, 'transition_blocked', `${blockedIds.size === 1 ? 'Eine Aufgabe erfüllt' : `${blockedIds.size} Aufgaben erfüllen`} die Voraussetzungen von „${target.name}“ nicht.`, { current: preview });
    }
    // Exception: same route as for the individual change (line, only allowed exceptions) – logged per task
    let overridden: string | null = null;
    if (blockedIds.size && !partial && input.override) {
      for (const r of rows.filter((x) => blockedIds.has(x.id))) {
        const g = await guardTransition(tx, ctx, { taskId: r.id, dueDate: r.dueDate, description: r.description, priority: r.priority, fields: r.fields ?? {} }, target.id, target.name, input.override);
        overridden = g.overridden;
      }
    }
    const moving = partial ? rows.filter((r) => !blockedIds.has(r.id)) : rows;
    const now = new Date();
    // 0.166 (W-R02): at the bottom of the target column, in its previous board order
    const top = moving.filter((r) => !r.parentId);
    const boardKeys = keysBetween(await maxBoard(tx, ctx.projectId, target.id), null, top.length);
    const keyOf = new Map(top.map((r, i) => [r.id, boardKeys[i]!]));
    for (const r of moving) {
      await tx
        .update(task)
        .set({ statusId: target.id, boardPosition: keyOf.get(r.id) ?? null, completedAt: target.category === 'done' ? (r.completedAt ?? now) : self.category === 'done' ? null : r.completedAt, version: r.version + 1, updatedAt: now })
        .where(eq(task.id, r.id));
    }
    if (overridden) for (const id of blockedIds) await emitTask(tx, ctx, opId, await reload(tx, ctx, id), { action: 'status-override', name: overridden });
    const kept = rows.length - moving.length;
    if (!kept) await tx.delete(taskStatus).where(eq(taskStatus.id, statusId));
    await emitEvent(tx, {
      scope: scopeOf(ctx.projectId),
      workspaceId: ctx.workspaceId,
      // Partial processing: the column remains – clients load as if they were removed
      type: kept ? 'status.cleared' : 'status.removed',
      actorId: ctx.actor.id,
      opId,
      entityId: statusId,
      payload: { statusId, targetId: target.id, moved: moving.length, kept },
    });
    await touchActivity(tx, ctx.projectId);
    return { moved: moving.length, kept, removed: !kept };
  });
}

/** Anyone who leaves the project is no longer responsible for open tasks (such as KaBa cleanupLostAccess) */
export interface Handover {
  replacement: string;
  signature: string;
}

function openAssignments(q: Tx | typeof db, projectId: string, userId: string) {
  return q.select({ id: task.id, version: task.version, title: task.title, areaId: task.areaId,
    sole: sql<boolean>`not exists (select 1 from ${taskAssignee} other where other.task_id = ${task.id} and other.user_id <> ${userId})` })
    .from(taskAssignee).innerJoin(task, eq(task.id, taskAssignee.taskId))
    .where(and(eq(taskAssignee.projectId, projectId), eq(taskAssignee.userId, userId), isNull(task.completedAt), isNull(task.archivedAt)))
    .orderBy(asc(task.id));
}

function visibleHandover(rows: Awaited<ReturnType<typeof openAssignments>>, access: Access) {
  const candidates = rows.filter(r => r.sole && seesTask(access, r));
  const signature = createHash('sha256').update(JSON.stringify(candidates.map(r => [r.id, r.version]))).digest('hex');
  return { signature, tasks: candidates.map(({ id, title }) => ({ id, title })) };
}

export async function previewHandover(projectId: string, userId: string, access: Access) {
  return visibleHandover(await openAssignments(db, projectId, userId), access);
}

export async function unassignFromOpenTasks(tx: Tx, ctx: ProjectCtx, userId: string, opId: string | null, transfer?: Handover) {
  // Lock in stable order, then read the current co-assignees after any concurrent edit.
  await openAssignments(tx, ctx.projectId, userId).for('update', { of: task });
  const rows = await openAssignments(tx, ctx.projectId, userId);
  const move = new Set<string>();
  if (transfer) {
    const { requireProject } = await import('../projects/policy.js');
    const lead = await requireProject(ctx.actor, ctx.projectId, 'lead', tx);
    if (lead.role !== 'lead' || userId === ctx.actor.id || transfer.replacement === userId) throw notFound();
    const current = visibleHandover(rows, lead.access);
    if (transfer.signature !== current.signature || !current.tasks.length) throw versionConflict(null);
    const { workspaceMember: wm, user } = schema;
    const [recipient] = await tx.select({ role: projectMember.role }).from(projectMember)
      .innerJoin(wm, and(eq(wm.workspaceId, ctx.workspaceId), eq(wm.userId, projectMember.userId)))
      .innerJoin(user, eq(user.id, wm.userId))
      .where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, transfer.replacement),
        eq(wm.suspended, false), eq(user.loginBlocked, false))).for('share');
    if (!recipient || recipient.role === 'guest') throw notFound();
    const access = await accessFor(tx, ctx.projectId, transfer.replacement, recipient.role);
    for (const t of current.tasks) move.add(t.id);
    for (const row of rows) if (move.has(row.id) && !seesTask(access, row)) throw notFound();
  }
  for (const r of rows) {
    await tx.delete(taskAssignee).where(and(eq(taskAssignee.taskId, r.id), eq(taskAssignee.userId, userId)));
    const added = transfer && move.has(r.id) ? [transfer.replacement] : [];
    if (added.length) {
      await tx.insert(taskAssignee).values({ projectId: ctx.projectId, taskId: r.id, userId: added[0]! });
      await follow(tx, ctx.projectId, r.id, added);
      await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: r.id, kind: 'assigned',
        actorId: ctx.actor.id, title: r.title, detail: await taskDetail(tx, ctx.projectId, r.id), userIds: added });
    }
    await tx.update(task).set({ version: r.version + 1, updatedAt: new Date() }).where(eq(task.id, r.id));
    await emitTask(tx, ctx, opId, await reload(tx, ctx, r.id), { action: 'assigned', added, removed: [userId] });
    for (const u of added) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.assigned',
      target: { kind: 'task', id: r.id }, key: `${r.id}:${u}:${opId}`, detail: u, actorId: ctx.actor.id });
  }
}

/* ---------- ADR 0114: Due date relative to a date ---------- */

/** Due date and date of commitment (working days according to the workspace calendar) */
export function boundDue(startDay: string, b: Pick<TaskEventBinding, 'offset' | 'unit'>, isHoliday?: (day: string) => boolean): string {
  return fromAnchor(startDay, b.offset, b.unit, isHoliday);
}

export interface BoundShift {
  taskId: string;
  title: string;
  from: string | null;
  to: string;
}

/**
 * Event has a new beginning: tied, open tasks migrate with (same transaction as the event). `dryRun` = preview.
 * Title only if the person acting sees the task.
 */
export async function shiftBoundTasks(tx: Tx, ctx: ProjectCtx & { access?: Access }, opId: string | null, eventId: string, startDay: string | null, dryRun = false): Promise<BoundShift[]> {
  if (!startDay) return [];
  const rows = await tx
    .select()
    .from(task)
    .where(and(eq(task.projectId, ctx.projectId), isNull(task.archivedAt), isNull(task.completedAt), sql`${task.eventBinding}->>'eventId' = ${eventId}`))
    .orderBy(asc(task.position))
    .for('update');
  if (!rows.length) return [];
  const { isHoliday } = await calendarOfProject(ctx.projectId);
  const out: BoundShift[] = [];
  for (const r of rows) {
    const to = boundDue(startDay, r.eventBinding!, isHoliday);
    if (to === r.dueDate) continue;
    const visible = !ctx.access || seesTask(ctx.access, { id: r.id, areaId: r.areaId });
    out.push({ taskId: r.id, title: visible ? r.title : 'Aufgabe in einem anderen Bereich', from: r.dueDate, to });
    if (dryRun) continue;
    const startDate = r.startDate && r.startDate > to ? to : r.startDate;
    await tx.update(task).set({ dueDate: to, startDate, version: r.version + 1, updatedAt: new Date() }).where(eq(task.id, r.id));
    await emitTask(tx, ctx, opId, (await repo.getTaskDto(tx, ctx.projectId, r.id))!, { action: 'updated', fields: ['dueDate'] });
  }
  return out;
}

/** Set or release binding (task window) – without `offset`, the current distance to the start of the event applies */
export async function setBinding(ctx: ProjectCtx & { access?: Access }, taskId: string, input: { opId: string; expectedVersion: number; eventId: string | null; offset?: number; unit: 'days' | 'workdays' }) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.binding', request: { taskId, ...request } }, 200, async (tx) => {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(await repo.getTaskDto(tx, ctx.projectId, taskId));
    let binding: TaskEventBinding | null = null;
    let due = row.dueDate;
    if (input.eventId) {
      const [e] = await tx.select({ startDay: schema.projectEvent.startDay, areaId: schema.projectEvent.areaId, cancelledAt: schema.projectEvent.cancelledAt }).from(schema.projectEvent).where(and(eq(schema.projectEvent.id, input.eventId), eq(schema.projectEvent.projectId, ctx.projectId)));
      if (!e || (ctx.access && !ctx.access.sees(e.areaId))) throw notFound('Diesen Termin gibt es nicht (mehr).');
      if (!e.startDay) throw unprocessable('Der Termin hat noch kein Datum.', { eventId: ['ohne Datum'] });
      const offset = input.offset ?? (row.dueDate ? daysBetween(e.startDay, row.dueDate) : 0);
      const unit = input.offset === undefined ? 'days' : input.unit;
      binding = { eventId: input.eventId, offset, unit };
      due = boundDue(e.startDay, binding, (await calendarOfProject(ctx.projectId)).isHoliday);
    }
    await tx.update(task).set({ eventBinding: binding, dueDate: due, version: row.version + 1, updatedAt: new Date() }).where(eq(task.id, taskId));
    const dto = (await repo.getTaskDto(tx, ctx.projectId, taskId))!;
    await emitTask(tx, ctx, opId, dto, { action: binding ? 'task-bound' : 'task-unbound' });
    return dto;
  });
}

/* ---------- ADR 0115: Complete and take the next step ---------- */

/**
 * An operation: Complete initial task (over) `updateTaskTx` – Repeat, add dependants, hints as usual and create
 * the next step in the same list, directly below it, with origin “Next step to take” opId Never create two
 * follow-up tasks.
 */
export async function nextStep(ctx: ProjectCtx & { access?: Access }, taskId: string, input: { opId: string; expectedVersion: number; title: string; assigneeIds?: string[]; dueDate?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<{ task: TaskDto; next: TaskDto }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.next-step', request: { taskId, ...request } }, 201, async (tx) => {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    const done = row.completedAt ? await reload(tx, ctx, taskId) : await updateTaskTx(tx, ctx, taskId, { expectedVersion: input.expectedVersion, patch: { completed: true } }, opId);
    if (row.completedAt && row.version !== input.expectedVersion) throw versionConflict(done);
    const next = await insertTask(tx, ctx, opId, {
      title: input.title,
      listId: row.listId,
      ...(row.parentId ? { parentId: row.parentId } : { sectionId: row.sectionId ?? undefined, afterId: taskId }),
      ...(input.assigneeIds?.length ? { assigneeIds: input.assigneeIds } : {}),
      ...(input.dueDate ? { dueDate: input.dueDate } : {}),
    });
    await addLinkTx(tx, ctx, opId, { kind: 'task', id: taskId }, { kind: 'task', id: next.id }, [row.areaId, row.areaId], true, 'next');
    return { task: done, next };
  });
}

/** Batch hydration and events only for simple schedule changes without due-date automations. */
export async function writeScheduleDates(tx: Tx, ctx: ProjectCtx, opId: string, changes: {
  taskId: string; version: number; dueDate: string | null; startDate?: string | null;
}[]) {
  const ordinary = async () => {
    for (const { taskId, version, ...patch } of changes) {
      await updateTaskTx(tx, ctx, taskId, { expectedVersion: version, patch }, opId);
    }
  };
  if (changes.length < 2 || changes.length > 1000 || changes.some(c => !c.dueDate || c.startDate !== undefined)
    || await hasActiveSignalRule(tx, ctx.projectId, 'task.dueChanged')) return ordinary();

  const rows = await tx.select().from(task).where(and(eq(task.projectId, ctx.projectId), isNull(task.archivedAt),
    inArray(task.id, changes.map(c => c.taskId)))).orderBy(task.id).for('update');
  const current = new Map(rows.map(r => [r.id, r]));
  if (rows.length !== changes.length || changes.some(c => current.get(c.taskId)?.version !== c.version)) throw versionConflict(null);
  if (rows.some(r => r.repeat || r.eventBinding || r.anchorRule || r.dueTime || r.milestone || r.completedAt)) return ordinary();
  const updated: (typeof task.$inferSelect)[] = [];
  for (const change of changes) {
    const row = current.get(change.taskId)!;
    if (row.startDate && row.startDate > change.dueDate!) throw unprocessable('Der Start liegt nach der Fälligkeit.', { startDate: ['nach Fälligkeit'] });
    const [saved] = await tx.update(task).set({ dueDate: change.dueDate, version: row.version + 1, updatedAt: new Date() })
      .where(and(eq(task.id, row.id), eq(task.version, row.version))).returning();
    if (!saved) throw versionConflict(null);
    updated.push(saved);
  }
  const dtos = await repo.taskDtos(tx, updated);
  await emitEvents(tx, dtos.map(dto => taskEvent(ctx, opId, dto, current.get(dto.id)!.areaId, { action: 'updated', fields: ['dueDate'] })));
  await touchActivity(tx, ctx.projectId);
}
