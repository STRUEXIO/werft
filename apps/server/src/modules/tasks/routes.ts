import { guardExecute } from '../access/guests.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  changeAssigneesInput, changeDependenciesInput, relatedTaskInput,
  changeLabelsInput,
  setFieldValuesInput,
  createListInput,
  createStatusInput,
  createTaskInput,
  createTasksBulkInput,
  mergeListInput,
  moveListInput,
  moveTaskInput,
  moveStatusInput,
  pinTaskInput,
  opIdSchema,
  removeStatusInput,
  updateListInput,
  updateStatusInput,
  updateTaskInput, assignAreaInput, calendarQuery, tableQuery, setCoverQuery, taskBindingInput, nextStepInput, transferTasksInput, statusRuleInput, updateStatusRuleInput, boardMoveInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, notFound, parseJson, forbidden } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { eq } from 'drizzle-orm';
import { lastSeq } from '../../platform/events.js';
import { requireEntity, requireProject } from '../projects/policy.js';
import { seesIntake, seesStructure, stageOf, type EntityKind, toolAccess, seesData } from '../access/service.js';
import { intakeAttention } from '../intake/service.js';
import { seesPeople } from '../people/service.js';
import * as repo from './repository.js';
import { daysBetween } from '@werft/domain';
import * as service from './service.js';
import * as schedule from './schedule.js';
import * as cover from './cover.js';
import * as storage from '../../platform/files.js';
import { areaScope } from '../areas/service.js';
import { pinnedItems } from '../pins/service.js';
import { originsOfTask, pendingDecisions } from '../talk/service.js';
import { pending as pendingApprovals } from '../approvals/service.js';
import { pagesLinkingTask } from '../docs/repository.js';
import { openFeedback } from '../files/comments.js';
import * as transfer from './transfer.js';
import * as transitions from './transitions.js';
import { listWorkflowInput } from '@werft/contracts';

export const tasks = new Hono<AppEnv>();
const opBody = z.object({ opId: opIdSchema });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Examine the project and build context for the use cases */
export async function projectCtx(c: Context<AppEnv>, projectId: string) {
  const actor = requireUser(c);
  const { project, role, access } = await requireProject(actor, projectId);
  return { actor, workspaceId: project.workspaceId, projectId: project.id, role, access };
}

/**
 * About one content (task, file, page...): identify project, check membership and access area – strange,
 * unknown and hidden look the same (404).
 */
export async function entityCtx(c: Context<AppEnv>, kind: EntityKind, id: string) {
  const actor = requireUser(c);
  const { project, role, access, areaId } = await requireEntity(actor, kind, id);
  return { actor, workspaceId: project.workspaceId, projectId: project.id, role, access, areaId };
}

/** About a task ID (only unarchived) */
export async function taskCtx(c: Context<AppEnv>) {
  requireUser(c);
  const id = c.req.param('tid') ?? '';
  const projectId = uuid.test(id) ? await repo.projectIdOfTask(db, id) : null;
  if (!projectId) throw notFound();
  return { ctx: await entityCtx(c, 'task', id), taskId: id };
}

const schedulePreviewInput = z.object({ workdays: z.boolean().optional(), taskId: z.string().uuid(), dueDate: z.iso.date(), startDate: z.iso.date().optional() });
const scheduleApplyInput = schedulePreviewInput.extend({ signature: z.string().regex(/^[0-9a-f]{64}$/), opId: opIdSchema });
const scheduleUndoInput = z.object({ operationId: opIdSchema, opId: opIdSchema });

tasks.get('/projects/:pid/schedule/critical', async c => c.json(await schedule.critical(await projectCtx(c, c.req.param('pid')), c.req.query('workdays') === 'true')));
tasks.get('/projects/:pid/schedule/conflicts', async c => c.json(await schedule.conflicts(await projectCtx(c, c.req.param('pid')))));
tasks.post('/projects/:pid/schedule/preview', async c => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const input = await parseJson(c, schedulePreviewInput);
  return c.json(await schedule.preview(ctx, input.taskId, input.dueDate, input.startDate, input.workdays));
});
tasks.post('/projects/:pid/schedule/apply', async c => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const result = await schedule.apply(ctx, await parseJson(c, scheduleApplyInput));
  return c.json(result.body, result.status);
});
tasks.post('/projects/:pid/schedule/undo', async c => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const result = await schedule.undo(ctx, await parseJson(c, scheduleUndoInput));
  return c.json(result.body, result.status);
});

tasks.get('/projects/:pid/tasks', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const state = c.req.query('state') === 'done' ? 'done' : 'open';
  const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') ?? 200) || 200));
  const listId = c.req.query('list');
  if (listId && !uuid.test(listId)) throw badRequest('Ungültige Liste.');
  if (listId) {
    const list = await repo.getList(db, ctx.projectId, listId);
    // P21: with task view, the task query itself decides what appears
    if (list && !seesStructure(ctx.access, list.areaId) && !ctx.access.tasks) throw notFound();
  }
  const after = repo.decodeCursor(c.req.query('after'));
  if (c.req.query('after') && !after) throw badRequest('Ungültiger Cursor.');
  // ADR 0370: `since` (ISO time) – only tasks finished since then (CalDAV shows finished tasks for a few days)
  const since = c.req.query('since');
  const doneSince = since ? new Date(since) : undefined;
  if (doneSince && Number.isNaN(doneSince.getTime())) throw badRequest('Ungültiger Zeitpunkt.');
  const cursor = await lastSeq(db, { type: 'project', id: ctx.projectId });
  const page = await repo.taskPage(db, ctx.projectId, { listId, state, after, limit, access: ctx.access, doneSince });
  return c.json({ ...page, cursor });
});

tasks.post('/projects/:pid/tasks', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.createTask(ctx, await parseJson(c, createTaskInput));
  return c.json(r.body, r.status);
});

/** ADR 0123: Move tasks to another project – `dryRun` provides the preview */
tasks.post('/projects/:pid/tasks/transfer', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const input = await parseJson(c, transferTasksInput);
  if (input.dryRun) return c.json(await transfer.previewTransfer(ctx, input));
  const r = await transfer.transferTasks(ctx, input);
  return c.json(r.body, r.status);
});

tasks.post('/projects/:pid/tasks/bulk', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.createTasksBulk(ctx, await parseJson(c, createTasksBulkInput));
  return c.json(r.body, r.status);
});

tasks.post('/projects/:pid/lists', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.createList(ctx, await parseJson(c, createListInput));
  return c.json(r.body, r.status);
});

/**
 * Using a list ID: identify a project, then check rights (foreign = unknown = 404). Hidden lists count to get
 * repetitions (same opId) their result; they reject the use cases themselves.
 */
async function listCtx(c: Context<AppEnv>) {
  requireUser(c);
  const id = c.req.param('lid') ?? '';
  const projectId = uuid.test(id) ? await repo.projectIdOfListIncludingArchived(db, id) : null;
  if (!projectId) throw notFound();
  return { ctx: await entityCtx(c, 'list', id), listId: id };
}

async function statusCtx(c: Context<AppEnv>) {
  requireUser(c);
  const id = c.req.param('sid') ?? '';
  const projectId = uuid.test(id) ? await repo.projectIdOfStatus(db, id) : null;
  if (!projectId) throw notFound();
  const ctx = await projectCtx(c, projectId);
  const status = await repo.getStatus(db, projectId, id);
  if (status?.listId) { const list = await repo.getList(db, projectId, status.listId); if (!list || !seesStructure(ctx.access, list.areaId)) throw notFound(); }
  return { ctx, statusId: id };
}

tasks.patch('/lists/:lid', async (c) => {
  const { ctx, listId } = await listCtx(c);
  const r = await service.updateList(ctx, listId, await parseJson(c, updateListInput));
  return c.json(r.body, r.status);
});

tasks.put('/lists/:lid/area', async (c) => {
  const { ctx, listId } = await listCtx(c);
  const r = await service.assignListArea(ctx, listId, await parseJson(c, assignAreaInput));
  return c.json(r.body, r.status);
});

tasks.post('/lists/:lid/move', async (c) => {
  const { ctx, listId } = await listCtx(c);
  const r = await service.moveList(ctx, listId, await parseJson(c, moveListInput));
  return c.json(r.body, r.status);
});

tasks.post('/lists/:lid/merge', async (c) => {
  const { ctx, listId } = await listCtx(c);
  const r = await service.mergeList(ctx, listId, await parseJson(c, mergeListInput));
  return c.json(r.body, r.status);
});

tasks.put('/lists/:lid/workflow', async (c) => {
  const { ctx, listId } = await listCtx(c);
  const r = await service.configureListWorkflow(ctx, listId, await parseJson(c, listWorkflowInput));
  return c.json(r.body, r.status);
});

tasks.post('/projects/:pid/statuses', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.createStatus(ctx, await parseJson(c, createStatusInput));
  return c.json(r.body, r.status);
});

tasks.patch('/statuses/:sid', async (c) => {
  const { ctx, statusId } = await statusCtx(c);
  const r = await service.updateStatus(ctx, statusId, await parseJson(c, updateStatusInput));
  return c.json(r.body, r.status);
});

tasks.post('/statuses/:sid/move', async (c) => {
  const { ctx, statusId } = await statusCtx(c);
  const r = await service.moveStatus(ctx, statusId, await parseJson(c, moveStatusInput));
  return c.json(r.body, r.status);
});

/** W-R05 (ADR 0173): Preview – which tasks meet the requirements of the goal, which do not */
tasks.get('/statuses/:sid/remove', async (c) => {
  const { ctx, statusId } = await statusCtx(c);
  const target = c.req.query('target') ?? '';
  if (!uuid.test(target)) throw badRequest('Ungültiges Ziel.');
  return c.json(await service.removeStatusPreview(ctx, statusId, target));
});

tasks.post('/statuses/:sid/remove', async (c) => {
  const { ctx, statusId } = await statusCtx(c);
  const r = await service.removeStatus(ctx, statusId, await parseJson(c, removeStatusInput));
  return c.json(r.body, r.status);
});

/** ADR 0170 (W3): Requirements for status – read all participants (structure), manage only the project management */
tasks.get('/projects/:pid/status-rules', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const visible = new Set((await repo.listsWithCounts(db, ctx.projectId, ctx.access)).map(l => l.id));
  const columns = new Set((await repo.statuses(db, ctx.projectId)).filter(s => !s.listId || visible.has(s.listId)).map(s => s.id));
  return c.json({ items: (await transitions.listRules(db, ctx.projectId)).filter(r => columns.has(r.statusId)) });
});
tasks.post('/projects/:pid/status-rules', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role !== 'lead') throw forbidden('Voraussetzungen legt die Projektleitung fest.');
  const r = await transitions.addRule(ctx, await parseJson(c, statusRuleInput));
  return c.json(r.body, r.status);
});
tasks.patch('/projects/:pid/status-rules/:rid', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role !== 'lead') throw forbidden('Voraussetzungen legt die Projektleitung fest.');
  const r = await transitions.updateRule(ctx, c.req.param('rid'), await parseJson(c, updateStatusRuleInput));
  return c.json(r.body, r.status);
});
tasks.delete('/projects/:pid/status-rules/:rid', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role !== 'lead') throw forbidden('Voraussetzungen legt die Projektleitung fest.');
  const { opId } = await parseJson(c, z.object({ opId: opIdSchema }));
  const r = await transitions.removeRule(ctx, c.req.param('rid'), opId);
  return c.json(r.body, r.status);
});
tasks.get('/tasks/:tid/transitions', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return c.json(await transitions.transitionsOf(ctx.projectId, taskId, ctx.access));
});

tasks.get('/tasks/:tid', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return c.json(await repo.getTaskDto(db, ctx.projectId, taskId));
});

/** W03: Cover image - thumbnail bytes in the hull ()`x-werft-upload`, source/excerpt/alternative text in the query */
tasks.put('/tasks/:tid/cover', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const q = setCoverQuery.safeParse(c.req.query());
  if (!q.success) throw badRequest('Ungültige Angaben zum Titelbild.');
  // With image bytes only if an image type is specified (otherwise: only change section/alternative text)
  const hasBody = (c.req.header('content-type') ?? '').startsWith('image/');
  const upload = hasBody ? await storage.receive(c.req.raw.body, cover.COVER_MAX_BYTES) : null;
  const r = await cover.setCover(ctx, taskId, { ...q.data, mime: c.req.header('content-type') ?? '', upload });
  return c.json(r.body, r.status);
});

tasks.delete('/tasks/:tid/cover', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const opId = opIdSchema.safeParse(c.req.query('opId'));
  if (!opId.success) throw badRequest('opId fehlt.');
  const r = await cover.removeCover(ctx, taskId, opId.data);
  return c.json(r.body, r.status);
});

/** Deliver thumbnail image – only registered and only who sees the task; never cached publicly */
tasks.get('/tasks/:tid/cover', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const found = await cover.coverForServe(ctx.projectId, taskId);
  if (!found) throw notFound();
  const { stream, size } = await storage.open(found.key).catch(() => {
    throw notFound();
  });
  return new Response(stream, {
    headers: {
      'content-type': found.mime,
      'content-length': String(size),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'private, max-age=300',
    },
  });
});

tasks.patch('/tasks/:tid', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const input = await parseJson(c, updateTaskInput);
  guardExecute(stageOf(ctx.access), input.patch, 'task');
  const r = await service.updateTask(ctx, taskId, input);
  return c.json(r.body, r.status);
});

/** ADR 0115: Complete and create the next step (complete = execute, create = edit) */
tasks.post('/tasks/:tid/next-step', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  if (stageOf(ctx.access) !== 'edit') throw forbidden('Einen nächsten Schritt anlegen darf, wer Aufgaben bearbeiten darf.');
  const r = await service.nextStep(ctx, taskId, await parseJson(c, nextStepInput));
  return c.json(r.body, r.status);
});

/** ADR 0114: Tie due to an event (migrate) or dissolve the bond */
tasks.put('/tasks/:tid/binding', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  guardExecute(stageOf(ctx.access), { dueDate: null }, 'task');
  const r = await service.setBinding(ctx, taskId, await parseJson(c, taskBindingInput));
  return c.json(r.body, r.status);
});

/** Briefing “Joy of Work” AF12: Take back the job (with a view to a resulting repetition) */
/** 0.166 (W-R01/W-R03): Filing on the board – status and position in one operation */
tasks.post('/tasks/:tid/board', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  guardExecute(stageOf(ctx.access), { statusId: null }, 'task');
  const r = await service.boardMove(ctx, taskId, await parseJson(c, boardMoveInput));
  return c.json(r.body, r.status);
});

tasks.post('/tasks/:tid/reopen', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const r = await service.reopenTask(ctx, taskId, await parseJson(c, z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative() })));
  return c.json(r.body, r.status);
});

tasks.patch('/tasks/:tid/assignees', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const r = await service.changeAssignees(ctx, taskId, await parseJson(c, changeAssigneesInput));
  return c.json(r.body, r.status);
});

/** P26: Dependencies (“waits”) */
tasks.get('/tasks/:tid/dependencies', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return c.json(await service.dependencies(ctx, taskId));
});

tasks.patch('/tasks/:tid/dependencies', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const r = await service.changeDependencies(ctx, taskId, await parseJson(c, changeDependenciesInput));
  return c.json(r.body, r.status);
});

tasks.post('/tasks/:tid/related-task', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const r = await service.createRelatedTask(ctx, taskId, await parseJson(c, relatedTaskInput));
  return c.json(r.body, r.status);
});

tasks.post('/tasks/:tid/move', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const input = await parseJson(c, moveTaskInput);
  if (input.createListInArea && ctx.role === 'guest') throw forbidden('Listen anlegen dürfen nur Projektmitglieder.');
  const r = await service.moveTask(ctx, taskId, input);
  return c.json(r.body, r.status);
});

tasks.post('/tasks/:tid/restore', async (c) => {
  requireUser(c);
  const id = c.req.param('tid');
  const ctx = await entityCtx(c, 'task', id);
  const { opId } = await parseJson(c, opBody);
  const r = await service.restoreTask(ctx, id, opId);
  return c.json(r.body, r.status);
});

tasks.delete('/tasks/:tid', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const { opId } = await parseJson(c, opBody);
  const r = await service.archiveTask(ctx, taskId, opId);
  return c.json(r.body, r.status);
});

/* ---------- Package P8: subtasks, labels at the task ---------- */

tasks.get('/tasks/:tid/subtasks', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return c.json({ items: await service.subtasks(ctx.projectId, taskId) });
});

tasks.patch('/tasks/:tid/labels', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const r = await service.changeLabels(ctx, taskId, await parseJson(c, changeLabelsInput));
  return c.json(r.body, r.status);
});

/* ---------- Package P18: custom fields ---------- */

tasks.patch('/tasks/:tid/fields', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const r = await service.setFieldValues(ctx, taskId, await parseJson(c, setFieldValuesInput));
  return c.json(r.body, r.status);
});

/* ---------- Package P9: Project overview, tacking ---------- */

tasks.get('/projects/:pid/overview', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const today = c.req.query('today') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw badRequest('Bitte das heutige Datum angeben (today=JJJJ-MM-TT).');
  // Audit 0.36 F01: Overview for the selected area (`area` = area ID, "general" or "all")
  const scope = await areaScope(db, ctx.projectId, c.req.query('area'));
  const [p] = await db.select({ settings: schema.project.settings }).from(schema.project).where(eq(schema.project.id, ctx.projectId));
  const [o, items, decisions] = await Promise.all([
    repo.overview(db, ctx.projectId, today, ctx.access, scope),
    pinnedItems(db, ctx.projectId, ctx.access, scope),
    // Audit 0.36 F07: pending decisions only with conversations
    (p?.settings?.tools ?? []).includes('talk') ? pendingDecisions(db, ctx.projectId, toolAccess(ctx.access, 'talk'), scope) : { n: 0, items: [] },
  ]);
  // Stage C: open approvals (visible content in the selected area)
  const approvals = await pendingApprovals(db, ctx.projectId, ctx.access, scope);
  // Assumption 0.58 F03: open file feedbacks ranked equally in the project status
  const feedback = (p?.settings?.tools ?? []).includes('files') ? await openFeedback(db, ctx.projectId, toolAccess(ctx.access, 'files'), scope) : { n: 0, items: [] };
  // ADR 0064: new processes/open queries – only with tools and only for authorized persons
  const intake = (p?.settings?.tools ?? []).includes('intake') && seesData(ctx.access, 'intake') ? await intakeAttention(ctx.projectId, ctx.access, scope) : 0;
  return c.json({ ...o, attention: { ...o.attention, decisions: decisions.n, decisionTopics: decisions.items, approvals: approvals.n, approvalItems: approvals.items, feedback: feedback.n, feedbackFiles: feedback.items, intake }, items });
});

/** Audit F10: Backlinks – where the task comes from and which pages link to it (only connected tools) */
tasks.get('/tasks/:tid/links', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const [p] = await db.select({ settings: schema.project.settings }).from(schema.project).where(eq(schema.project.id, ctx.projectId));
  const tools = p?.settings?.tools ?? [];
  const [talk, pages] = await Promise.all([
    tools.includes('talk') ? originsOfTask(db, ctx.projectId, taskId, toolAccess(ctx.access, 'talk')) : [],
    tools.includes('docs') ? pagesLinkingTask(db, ctx.projectId, taskId, toolAccess(ctx.access, 'docs')) : [],
  ]);
  return c.json({ items: [...talk, ...pages] });
});

tasks.put('/tasks/:tid/pin', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const r = await service.setPinned(ctx, taskId, await parseJson(c, pinTaskInput));
  return c.json(r.body, r.status);
});

/* ---------- Package P16: Table and calendar (views of the same tasks) ---------- */

tasks.get('/projects/:pid/table', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const query = tableQuery.safeParse(c.req.query());
  if (!query.success) throw badRequest('Ungültige Abfrage der Tabelle.');
  // ADR 0227: filter by participant only with personal data right – otherwise the filter remains ineffective (does not reveal anything)
  const { contact, role, ...rest } = query.data;
  const people = (contact || role) && (await seesPeople(db, ctx));
  const scoped = { ...rest, assignee: rest.assignee === 'me' ? ctx.actor.id : rest.assignee };
  return c.json(await repo.taskTable(db, ctx.projectId, people ? { ...scoped, contact, role } : scoped, ctx.access, await areaScope(db,ctx.projectId,rest.area)));
});

tasks.get('/projects/:pid/calendar', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const query = calendarQuery.safeParse(c.req.query());
  if (!query.success) throw badRequest('Ungültiger Zeitraum.');
  const { from, to, lists, span } = query.data;
  if (daysBetween(from, to) > (span ? 120 : 62)) throw badRequest(span ? 'Höchstens vier Monate auf einmal.' : 'Höchstens zwei Monate auf einmal.');
  return c.json({ items: await repo.calendar(db, ctx.projectId, from, to, lists, ctx.access, !!span) });
});
