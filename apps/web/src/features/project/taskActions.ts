import type { ImportTasksInput, ImportTasksResult, ProjectSnapshotDto, TaskDto, UpdateTaskInput } from '@werft/contracts';
import { keyBetween } from '@werft/domain';
import { t } from '../../i18n/index.js';
import { sameTaskValue } from './taskConflict.js';
import { api, ApiError, newOpId as makeOpId } from '../../platform/api.js';
import { drafts } from '../../platform/drafts.js';
import type { OutboxEntry } from '../../platform/outbox.js';
import { removeTask, setMyDayPinned, upsertTask } from '../../platform/realtime.js';
import { keys, queryClient } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { reviewTitle } from '../../platform/titleReview.js';
import { toast } from '../../platform/toast.js';
import { offerUndo, type Revert } from '../../platform/undo.js';

/** opId of the last recorded change (for "undo" before sending) */
let lastOpId: string | undefined;
const newOpId = () => (lastOpId = makeOpId());

/**
 * Write paths for tasks (package P3). Each change goes through the initial basket (`platform/outbox.ts`):
 * immediately visible as an overlay, permanently stored until the server confirms, repetition with the same
 * opId. server responses and live events run through the same sorting (`upsertTask`).
 */

type Patch = UpdateTaskInput['patch'];

/** Preliminary entries are at the end, among each other in input order – also over reloading */
let tempSeq = 0;
const tempPosition = () => `￿${Date.now().toString(36).padStart(9, '0')}${String(++tempSeq).padStart(4, '0')}`;

const addDraftKey = (listId: string) => `add.${listId}`;

function tempTask(projectId: string, listId: string, opId: string, title: string, i = 0): TaskDto {
  const now = new Date().toISOString();
  return {
    id: `tmp-${opId}-${i}`,
    projectId,
    // Number is assigned to the server; 0 = none yet (key appears after saving)
    number: 0,
    listId,
    sectionId: null,
    parentId: null,
    // ADR 0172: no position at the end of the column until the server assigns it
    boardPosition: null,
    title,
    dependsOn: [],
    blockers: 0,
    description: null,
    statusId: '',
    completedAt: null,
    startDate: null,
    dueDate: null,
    dueTime: null,
    priority: null,
    assigneeIds: [],
    commentCount: 0,
    attachmentCount: 0,
    labelIds: [],
    fields: {},
    accent: null,
    cover: null,
    milestone: false,
    repeat: null,
    repeatSpawned: false,
    subtaskCount: 0,
    subtaskDone: 0,
    checklistCount: 0,
    checklistDone: 0,
    onOverview: false,
    position: tempPosition(),
    version: 0,
    createdBy: null,
    createdAt: now,
    updatedAt: now,
  };
}

const messageOf = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : t('task.failed'));

/** Rejected titles back to the input field of their list so that nothing is lost */
function giveBackTitles(e: OutboxEntry, err: unknown) {
  const body = e.body as { listId: string; title?: string; titles?: string[] };
  const titles = body.titles ?? (body.title ? [body.title] : []);
  drafts.append((e.meta as { draftKey?: string } | undefined)?.draftKey ?? addDraftKey(body.listId), titles.join(' · '));
  toast(t('sync.createFailed', { message: messageOf(err) }), { kind: 'error', ms: 8000 });
}

/**
 * Same React key for preliminary and saved task: the line is not rebuilt when the server grab comes (P5
 * measurement: the second setup cost most of the time on the mobile; focus is retained).
 */
const stableKeys = new Map<string, string>();
export const rowKey = (id: string) => stableKeys.get(id) ?? id;

outbox.register('task.create', {
  done: (e, r) => {
    const tempId = (e.meta as { tempId?: string } | undefined)?.tempId;
    if (tempId) stableKeys.set((r as TaskDto).id, tempId);
    upsertTask(e.projectId, r as TaskDto);
    if ((e.body as { myDay?: boolean }).myDay) setMyDayPinned(r as TaskDto, true);
    // AF09: List grows above threshold → one-time structural aid (reloaded)
    if (!(r as TaskDto).parentId) void import('../hints/triggers.js').then((m) => m.afterCreate(e.projectId, (r as TaskDto).listId));
  },
  fail: giveBackTitles,
  expired: (e) => giveBackTitles(e, new Error(t('sync.expired'))),
});

outbox.register('task.myday', {
  done: (e) => {
    const m = e.meta as { task: TaskDto; on: boolean };
    setMyDayPinned(m.task, m.on);
    // AF16: Tag and order of focus coming from the server
    void queryClient.invalidateQueries({ queryKey: ['inbox', 'day'] });
  },
  fail: (_e, err) => {
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
});

/** For today (or from `forDay`, e.g. tomorrow – AF16) mark up or remove from My day (personally) */
export function setPinned(task: TaskDto, on: boolean, forDay: string | null = null): { opId: string; done: Promise<unknown> } {
  const opId = newOpId();
  const done = outbox
    .enqueue({
      opId,
      kind: 'task.myday',
      projectId: task.projectId,
      method: 'PUT',
      url: `/api/tasks/${task.id}/my-day`,
      body: { opId, on, ...(on && forDay ? { forDay } : {}) },
      overlay: { type: 'patch', taskId: task.id, fields: { pinned: on, pinnedFor: on ? forDay : null } as Partial<TaskDto> },
      meta: { task, on },
    });
  done.catch(() => {});
  // 0.205.0: Return for undo (My day: postpone, day end)
  return { opId, done };
}

outbox.register('task.bulk', {
  done: (e, r) => {
    const items = (r as { items: TaskDto[] }).items;
    items.forEach((x) => upsertTask(e.projectId, x));
    if (items[0]) void import('../hints/triggers.js').then((m) => m.afterCreate(e.projectId, items[0]!.listId));
  },
  fail: giveBackTitles,
  expired: (e) => giveBackTitles(e, new Error(t('sync.expired'))),
});

/* ---------- 0.63: several tasks at once (Insert with query, dialogue "Import tasks...") ---------- */

outbox.register('task.import', {
  done: (e, r) => {
    const res = r as ImportTasksResult;
    res.items.forEach((x) => upsertTask(e.projectId, x));
    // New statuses/labels also come as an event; the snapshot is thus immediately complete
    if (res.statuses || res.labels) void queryClient.invalidateQueries({ queryKey: keys.project(e.projectId) });
    if (res.items[0]) void import('../hints/triggers.js').then((m) => m.afterCreate(e.projectId, res.items[0]!.listId));
  },
  fail: (e, err) => {
    // Nothing is lost: the text can be re-examined in dialogue
    const m = e.meta as { text?: string; listId?: string; statusId?: string; sectionId?: string } | undefined;
    toast(t('import.failed', { message: messageOf(err) }), {
      kind: 'error',
      ms: 12_000,
      ...(m?.text ? { action: { label: t('import.reopen'), run: () => void import('../import/store.js').then((x) => x.openTaskImport({ projectId: e.projectId, listId: m.listId, statusId: m.statusId, sectionId: m.sectionId, text: m.text })) } } : {}),
    });
  },
  expired: () => void toast(t('import.failed', { message: t('sync.expired') }), { kind: 'error' }),
});

/**
 * Create tasks from a tested plan – via the starting basket (also offline), immediately visible as preliminary
 * lines. Feedback with “Undo” (archives exactly these tasks; not for guests).
 */
export function importTasks(input: { projectId: string } & Omit<ImportTasksInput, 'opId' | 'useSourceColumns' | 'memberMap'> & Partial<Pick<ImportTasksInput, 'useSourceColumns' | 'memberMap'>>, opts: { listId: string; text?: string; undo: boolean; statusFor?: (key: string) => string | undefined }): Promise<ImportTasksResult> {
  const opId = newOpId();
  const temps = input.plan.tasks.filter(t => !t.match || t.match.action === 'copy').map((x, i) => ({ ...tempTask(input.projectId, opts.listId, opId, x.title, i), dueDate: x.dueDate, statusId: opts.statusFor?.(x.columnKey) ?? input.statusId ?? '' }));
  const { projectId, ...body } = input;
  const done = outbox.enqueue({
    opId,
    kind: 'task.import',
    projectId,
    method: 'POST',
    url: `/api/projects/${projectId}/tasks/import`,
    body: { opId, ...body },
    overlay: { type: 'create', tasks: temps },
    meta: { text: opts.text, listId: input.listId, statusId: input.statusId, sectionId: input.sectionId },
  }) as Promise<ImportTasksResult>;
  const n = temps.length;
  if (input.plan.tasks.some(t => t.match)) {
    void done.then(() => {
      void queryClient.invalidateQueries({ queryKey: keys.project(projectId) });
      toast(t('import.reviewDone', { n, skipped: input.plan.tasks.filter(t => t.match?.action === 'skip').length,
        updates: input.plan.tasks.filter(t => t.match?.action === 'update').length }));
    }).catch(() => {});
    return done;
  }
  const revert: Revert = async () => {
    const r = await done;
    const u = await api.post<{ archived: number }>(`/api/projects/${projectId}/tasks/import/undo`, { opId: makeOpId(), taskIds: r.items.map((x) => x.id) });
    r.items.forEach((x) => removeTask(projectId, x.id));
    return u.archived === r.items.length ? null : t('import.undoPartial', { n: u.archived });
  };
  offerUndo(n === 1 ? t('import.done1') : t('import.done', { n }), opts.undo ? [{ opId, done, revert }] : [], { ms: 10_000 });
  return done;
}

/** Fields touching a change (for conflict review) */
function touched(patch: Patch): (keyof TaskDto)[] {
  const map: Record<string, keyof TaskDto> = { completed: 'completedAt' };
  return Object.keys(patch).map((k) => map[k] ?? (k as keyof TaskDto));
}


/** ADR 0170: Combine failed status changes in a bulk action into one notification. */
let blocked: { id: string; title: string; message: string }[] = [];
let blockedTimer = 0;
function blockedNote(x: { id: string; title: string; message: string }) {
  blocked.push(x);
  window.clearTimeout(blockedTimer);
  blockedTimer = window.setTimeout(() => {
    const list = blocked;
    blocked = [];
    const first = list[0]!;
    const open = () => void import('../../app/router.js').then(({ router }) => router.navigate({ to: '.', search: ((prev: Record<string, unknown>) => ({ ...prev, aufgabe: first.id })) as never }));
    toast(list.length === 1 ? t('transition.blocked', { title: first.title, message: first.message }) : t('transition.blockedMany', { n: list.length, message: first.message }), {
      kind: 'error',
      ms: 12_000,
      action: { label: t('transition.open'), run: open },
    });
  }, 300);
}

/**
 * W-R06 (ADR 0173): Pointing rules of the target after switching to the action show – without locking. Applies
 * to status selection, hooks, drags, table and collection action (all via the same starting basket); several
 * bundles.
 */
let hinted: { title: string; text: string }[] = [];
let hintTimer = 0;
function hintNote(x: { title: string; text: string }) {
  hinted.push(x);
  window.clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => {
    const list = hinted;
    hinted = [];
    const texts = [...new Set(list.map((h) => h.text))];
    toast(list.length === 1 ? t('transition.hint', { title: list[0]!.title, message: list[0]!.text }) : t('transition.hintMany', { n: list.length, message: texts.join(' ') }), { ms: 10_000 });
  }, 300);
}

/** Response to a status change; the reference text does not belong in the cache */
function takeTask(projectId: string, r: TaskDto) {
  const { transitionHint, ...dto } = r;
  if (transitionHint) hintNote({ title: dto.title, text: transitionHint });
  upsertTask(projectId, dto);
}

outbox.register('task.update', {
  done: (e, r) => takeTask(e.projectId, r as TaskDto),
  fail: (e, err) => {
    const meta = e.meta as { base: TaskDto; rebases: number };
    const body = e.body as { expectedVersion: number; patch: Patch };
    const current = err instanceof ApiError && err.code === 'version_conflict' ? (err.body.current as TaskDto | undefined) : undefined;
    if (current) {
      // Only other fields have been changed: put to the new state and resend (no conflict for the person)
      const sameFields = touched(body.patch).every((f) => sameTaskValue(current[f], meta.base[f]));
      if (sameFields && meta.rebases < 5) {
        return { opId: newOpId(), body: { ...body, expectedVersion: current.version }, meta: { base: current, rebases: meta.rebases + 1 } };
      }
      upsertTask(e.projectId, current);
      const fields = e.overlay?.type === 'patch' ? e.overlay.fields : {};
      if (typeof body.patch.title === 'string' && Object.keys(body.patch).length === 1) {
        if (body.patch.title !== current.title) reviewTitle({
          current: current.title,
          mine: body.patch.title,
          apply: () => void updateTask(current, body.patch, fields).catch(() => {}),
        });
        return;
      }
      toast(t('sync.conflict', { title: current.title }), {
        kind: 'error',
        ms: 12_000,
        action: { label: t('sync.keepMine'), run: () => void updateTask(current, body.patch, fields).catch(() => {}) },
      });
      return;
    }
    if (err instanceof ApiError && err.status === 404) {
      removeTask(e.projectId, meta.base.id);
      toast(t('task.notFound'), { kind: 'error' });
      return;
    }
    // ADR 0170 (W3): Requirement for the target status is missing – initial state remains (overlay is omitted), give reason
    // and lead to solution (open the task); applies to hooks, drags, table, aggregation action and offline matching
    if (err instanceof ApiError && err.code === 'transition_blocked') {
      blockedNote({ id: meta.base.id, title: meta.base.title, message: err.message });
      return;
    }
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
  expired: (e) => toast(t('sync.expiredChange', { title: (e.meta as { base: TaskDto }).base.title }), { kind: 'error', ms: 10_000 }),
});

outbox.register('task.move', {
  done: (e, r) => upsertTask(e.projectId, r as TaskDto),
  fail: (e, err) => {
    const meta = e.meta as { rebases: number; sourceListId?: string };
    const current = err instanceof ApiError && err.code === 'version_conflict' ? (err.body.current as TaskDto | undefined) : undefined;
    // The intention “afterwards” continues to apply, even if someone has changed something else in the task in the meantime
    if (current && (!meta.sourceListId || current.listId === meta.sourceListId) && meta.rebases < 5) {
      return { opId: newOpId(), body: { ...(e.body as object), expectedVersion: current.version }, meta: { ...meta, rebases: meta.rebases + 1 } };
    }
    if (current) upsertTask(e.projectId, current);
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
});

outbox.register('task.board', {
  done: (e, r) => takeTask(e.projectId, r as TaskDto),
  fail: (e, err) => {
    const meta = e.meta as { base: TaskDto; rebases: number };
    const current = err instanceof ApiError && err.code === 'version_conflict' ? (err.body.current as TaskDto | undefined) : undefined;
    // The intention “hereafter” continues to apply as long as no one has set the status differently in the meantime
    if (current && current.statusId === meta.base.statusId && meta.rebases < 5) {
      return { opId: newOpId(), body: { ...(e.body as object), expectedVersion: current.version }, meta: { base: current, rebases: meta.rebases + 1 } };
    }
    if (current) {
      upsertTask(e.projectId, current);
      toast(t('sync.conflict', { title: current.title }), { kind: 'error', ms: 12_000 });
      return;
    }
    if (err instanceof ApiError && err.status === 404) {
      removeTask(e.projectId, meta.base.id);
      toast(t('task.notFound'), { kind: 'error' });
      return;
    }
    if (err instanceof ApiError && err.code === 'transition_blocked') {
      blockedNote({ id: meta.base.id, title: meta.base.title, message: err.message });
      return;
    }
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
  expired: (e) => toast(t('sync.expiredChange', { title: (e.meta as { base: TaskDto }).base.title }), { kind: 'error', ms: 10_000 }),
});

outbox.register('task.archive', {
  done: (e) => removeTask(e.projectId, (e.meta as { taskId: string }).taskId),
  fail: (_e, err) => {
    if (err instanceof ApiError && err.status === 404) return; // Already gone – goal achieved
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
});

outbox.register('task.restore', {
  done: (e, r) => upsertTask(e.projectId, r as TaskDto),
  fail: (_e, err) => {
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
});

outbox.register('task.dependencies', {
  done: (e, r) => {
    upsertTask(e.projectId, r as TaskDto);
    // The dependency graph uses the task table. Refresh it even if the socket misses the event.
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'table'] });
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'deps'] });
  },
  fail: (e, err) => {
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'deps'] });
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
});

outbox.register('task.related-create', {
  done: (e, r) => {
    const result = r as import('@werft/contracts').RelatedTaskResult;
    upsertTask(e.projectId, result.task); upsertTask(e.projectId, result.created);
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'table'] });
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'deps'] });
  },
  fail: (e, err) => {
    drafts.replaceText((e.meta as { draftKey: string }).draftKey, (e.body as { title: string }).title);
    toast(t('sync.createFailed', { message: messageOf(err) }), { kind: 'error' });
  },
});

export function createDependencyTask(task: TaskDto, title: string, direction: 'before' | 'after', draftKey: string, details: Pick<import('@werft/contracts').RelatedTaskInput, 'description' | 'dueDate' | 'assigneeIds'> = {}) {
  const base = projectedBase(task), opId = newOpId();
  const temp = { ...tempTask(task.projectId, task.listId, opId, title), description: details.description ?? null, dueDate: details.dueDate ?? null, assigneeIds: details.assigneeIds ?? [], sectionId: task.sectionId, dependsOn: direction === 'after' ? [task.id] : [] };
  return outbox.enqueue({ opId, kind: 'task.related-create', projectId: task.projectId, method: 'POST', url: `/api/tasks/${task.id}/related-task`, body: { opId, expectedVersion: base.version, title, direction, ...details }, overlay: { type: 'create', tasks: [temp] }, meta: { draftKey } }) as Promise<import('@werft/contracts').RelatedTaskResult>;
}

outbox.register('task.assignees', {
  done: (e, r) => upsertTask(e.projectId, r as TaskDto),
  fail: (_e, err) => {
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
});

/**
 * Create. `listId` empty = default list of the project (e.g. from My Day). `myDay` notes the task for the
 * creator and assigns it to him (package P7).
 */
export function createTask(
  projectId: string,
  listId: string,
  title: string,
  opts: { afterId?: string; statusId?: string; completed?: boolean; myDay?: { userId: string }; sectionId?: string | null; parentId?: string; dueDate?: string; assigneeIds?: string[]; priority?: number; labelIds?: string[]; draftKey?: string } = {},
): Promise<TaskDto> {
  const opId = newOpId();
  const temp = {
    ...tempTask(projectId, listId, opId, title),
    sectionId: opts.sectionId ?? null,
    parentId: opts.parentId ?? null,
    statusId: opts.statusId ?? '',
    completedAt: opts.completed ? new Date().toISOString() : null,
    dueDate: opts.dueDate ?? null,
    ...(opts.assigneeIds?.length ? { assigneeIds: opts.assigneeIds } : {}),
    ...(opts.priority ? { priority: opts.priority } : {}),
    ...(opts.labelIds?.length ? { labelIds: opts.labelIds } : {}),
    ...(opts.myDay ? { assigneeIds: [opts.myDay.userId], pinned: true } : {}),
  };
  return outbox.enqueue<TaskDto>({
    opId,
    kind: 'task.create',
    projectId,
    method: 'POST',
    url: `/api/projects/${projectId}/tasks`,
    body: {
      opId,
      title,
      ...(listId ? { listId } : {}),
      ...(opts.afterId ? { afterId: opts.afterId } : {}),
      ...(opts.statusId ? { statusId: opts.statusId } : {}),
      ...(opts.sectionId ? { sectionId: opts.sectionId } : {}),
      ...(opts.parentId ? { parentId: opts.parentId } : {}),
      ...(opts.dueDate ? { dueDate: opts.dueDate } : {}),
      ...(opts.assigneeIds?.length ? { assigneeIds: opts.assigneeIds } : {}),
      ...(opts.priority ? { priority: opts.priority } : {}),
      ...(opts.labelIds?.length ? { labelIds: opts.labelIds } : {}),
      ...(opts.myDay ? { myDay: true, assigneeIds: [opts.myDay.userId] } : {}),
    },
    overlay: { type: 'create', tasks: [temp] },
    meta: { tempId: temp.id, ...(opts.draftKey ? { draftKey: opts.draftKey } : {}) },
  });
}

export function createTasks(projectId: string, listId: string, titles: string[], sectionId?: string | null): Promise<{ items: TaskDto[] }> {
  // Multi-line insertion into a section: create individually (collective creation knows no sections)
  if (sectionId) return Promise.all(titles.map((x) => createTask(projectId, listId, x, { sectionId }))).then((items) => ({ items }));
  const opId = newOpId();
  return outbox.enqueue({
    opId,
    kind: 'task.bulk',
    projectId,
    method: 'POST',
    url: `/api/projects/${projectId}/tasks/bulk`,
    body: { opId, titles, listId },
    overlay: { type: 'create', tasks: titles.map((x, i) => tempTask(projectId, listId, opId, x, i)) },
  });
}

/**
 * Change with version check. `fields` is the immediately visible effect. The handler solves conflicts above:
 * other fields → automatically reset; same field → show server status, input retrieved by action.
 */
/**
 * Assumption 0.49 F01: Starting status of a change = latest known server status (details cache,
 * version-conscious) plus still open own changes of the same task ("advanced"). Otherwise, a rapid subsequent
 * change from a view with an older object (calendar, timeline) bounces off on your own previous object. Real
 * foreign changes remain protected: their fields are not in your own open changes.
 */
export function projectedBase(base: TaskDto): TaskDto {
  const cached = queryClient.getQueryData<TaskDto>(keys.task(base.projectId, base.id));
  let out = cached && cached.version > base.version ? cached : base;
  for (const e of outbox.entries()) {
    if (e.projectId !== base.projectId || e.overlay?.type !== 'patch' || e.overlay.taskId !== base.id) continue;
    out = { ...out, ...e.overlay.fields };
  }
  return out;
}

export function updateTask(given: TaskDto, patch: Patch, fields: Partial<TaskDto>): Promise<TaskDto> {
  // Never authorize a title overwrite against a version the editor has not seen.
  const projected = projectedBase(given);
  const base = patch.title !== undefined && projected.title !== given.title ? given : projected;
  const opId = newOpId();
  return outbox.enqueue<TaskDto>({
    opId,
    kind: 'task.update',
    projectId: base.projectId,
    method: 'PATCH',
    url: `/api/tasks/${base.id}`,
    body: { opId, expectedVersion: base.version, patch },
    overlay: { type: 'patch', taskId: base.id, fields },
    meta: { base, rebases: 0 },
  });
}

export function setCompleted(task: TaskDto, completed: boolean): Promise<unknown> {
  // AF12: a completed repetition may already have its successor – reopening takes both into account
  if (!completed && task.completedAt && task.repeatSpawned) {
    return reopenTask(task).then(
      (note) => note && toast(note, { ms: 10_000 }),
      (err) => toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' }),
    );
  }
  const done = updateTask(task, { completed }, { completedAt: completed ? new Date().toISOString() : null });
  const opId = lastOpId;
  // The server decides whether the rule still creates a successor; never promise a date before acknowledgement.
  if (completed && !task.completedAt && task.repeat && !task.repeatSpawned) {
    offerUndo(t('repeat.completed'), [{ opId, done, revert: () => reopenTask(task) }]);
  }
  // AF09: Suggestions after your own completion (waiting task can start, all steps ready)
  if (completed && !task.completedAt) done.then((r) => r && void import('../hints/triggers.js').then((m) => m.afterComplete(task)), () => {});
  if (completed && !task.completedAt && task.milestone && !task.repeat) {
    // AF13: a milestone reached once receives a quiet special feedback
    done.then(() => toast(t('feedback.milestone', { title: task.title }), { kind: 'success', ms: 6000 }), () => {});
  }
  return done;
}

/**
 * Move within or between lists.The preliminary position is calculated by the browser using the same procedure
 * as the server; the final one provides the answer.
 */
export async function moveTask(task: TaskDto, listId: string, prev: TaskDto | null, next: TaskDto | null, sectionId?: string | null, createListInArea?: { areaId: string | null; name: string }, chosenStatusId?: string): Promise<unknown> {
  let targetStatusId = chosenStatusId;
  if (listId !== task.listId && !targetStatusId) {
    const snapshot = queryClient.getQueryData<ProjectSnapshotDto>(keys.snapshot(task.projectId)) ?? await api.get<ProjectSnapshotDto>(`/api/projects/${task.projectId}/snapshot`);
    const target = snapshot.lists.find(l => l.id === listId);
    const choices = snapshot.statuses.filter(s => (s.listId ?? null) === (target?.ownWorkflow ? listId : null));
    if (!choices.some(s => s.id === task.statusId)) {
      const current = snapshot.statuses.find(s => s.id === task.statusId);
      const suggestion = choices.find(s => s.name === current?.name)?.id;
      const selected = await (await import('./ChooseListStatus.js')).chooseListStatus(choices, suggestion);
      if (!selected) return;
      targetStatusId = selected;
    }
  }
  // Section: omitted = retained (in the same list), when changing the list without section
  const section = sectionId !== undefined ? sectionId : listId === task.listId ? task.sectionId : null;
  let position = task.position;
  try {
    position = keyBetween(prev?.position ?? null, next?.position ?? null);
  } catch {
    /* Collision: the server recalculates */
  }
  const opId = newOpId();
  return outbox
    .enqueue({
      opId,
      kind: 'task.move',
      projectId: task.projectId,
      method: 'POST',
      url: `/api/tasks/${task.id}/move`,
      body: { opId, expectedVersion: task.version, listId, targetStatusId, sectionId: section, ...(createListInArea ? { createListInArea } : {}), ...(prev ? { afterId: prev.id } : next ? { beforeId: next.id } : {}) },
      overlay: { type: 'patch', taskId: task.id, fields: { listId, position, sectionId: section, ...(targetStatusId ? { statusId: targetStatusId } : {}) } },
      meta: { rebases: 0, sourceListId: task.listId },
    })
    .catch(() => {});
}

/**
 * ADR 0172 (check W-R01–W-R03): File on the board as ONE operation – target status and location between `above`
 * and `below` (below). Preview = Result: Overlay with the same board position as the server calculates; if the
 * status is rejected, the overlay is omitted and the card is back where it was.
 */
export function completionAfterStatus(task: TaskDto, status: { id: string; category: string }) {
  if (status.id === task.statusId) return task.completedAt;
  const snapshot = queryClient.getQueryData<ProjectSnapshotDto>(keys.snapshot(task.projectId));
  const old = snapshot?.statuses.find(s => s.id === task.statusId);
  return status.category === 'done' ? task.completedAt ?? new Date().toISOString() : old?.category === 'done' ? null : task.completedAt;
}

export function boardMove(given: TaskDto, status: { id: string; category: string }, above: TaskDto | null, below: TaskDto | null): Promise<TaskDto> {
  const task = projectedBase(given);
  let boardPosition = task.boardPosition;
  try {
    boardPosition = above || below ? keyBetween(above?.boardPosition ?? null, below?.boardPosition ?? null) : keyBetween(boardPosition, null);
  } catch {
    /* Collision or old stock: the server redistributes */
  }
  const fields: Partial<TaskDto> = { boardPosition };
  if (status.id !== task.statusId) {
    fields.statusId = status.id;
    fields.completedAt = completionAfterStatus(task, status);
  }
  const opId = newOpId();
  return outbox.enqueue<TaskDto>({
    opId,
    kind: 'task.board',
    projectId: task.projectId,
    method: 'POST',
    url: `/api/tasks/${task.id}/board`,
    body: { opId, expectedVersion: task.version, statusId: status.id, afterId: above?.id ?? null, beforeId: below?.id ?? null },
    overlay: { type: 'patch', taskId: task.id, fields },
    meta: { base: task, rebases: 0 },
  });
}

/** Delete several at once (collection, package P8): a message with “Undo” for all */
export function archiveTasks(tasks: TaskDto[]): void {
  const ops = tasks.map((task) => {
    const opId = newOpId();
    void outbox
      .enqueue({ opId, kind: 'task.archive', projectId: task.projectId, method: 'DELETE', url: `/api/tasks/${task.id}`, body: { opId }, overlay: { type: 'remove', taskId: task.id }, meta: { taskId: task.id } })
      .catch(() => {});
    return { task, opId };
  });
  toast(t('select.deleted', { n: tasks.length }), {
    action: {
      label: t('common.undo'),
      run: () => {
        for (const { task, opId } of ops) {
          if (outbox.cancel(opId)) continue;
          const restoreOp = newOpId();
          void outbox
            .enqueue({ opId: restoreOp, kind: 'task.restore', projectId: task.projectId, method: 'POST', url: `/api/tasks/${task.id}/restore`, body: { opId: restoreOp }, overlay: { type: 'create', tasks: [task] } })
            .catch(() => {});
        }
      },
    },
  });
}

/** Delete = archive. “Undo” will take the change back as long as it has not yet been sent. */
export function archiveTask(task: TaskDto): void {
  const opId = newOpId();
  void outbox
    .enqueue({
      opId,
      kind: 'task.archive',
      projectId: task.projectId,
      method: 'DELETE',
      url: `/api/tasks/${task.id}`,
      body: { opId },
      overlay: { type: 'remove', taskId: task.id },
      meta: { taskId: task.id },
    })
    .catch(() => {});
  toast(t('task.deleted', { title: task.title }), {
    action: {
      label: t('common.undo'),
      run: () => {
        if (outbox.cancel(opId)) return;
        const restoreOp = newOpId();
        void outbox
          .enqueue({
            opId: restoreOp,
            kind: 'task.restore',
            projectId: task.projectId,
            method: 'POST',
            url: `/api/tasks/${task.id}/restore`,
            body: { opId: restoreOp },
            overlay: { type: 'create', tasks: [task] },
          })
          .catch(() => {});
      },
    },
  });
}

export function changeAssignees(task: TaskDto, add: string[], remove: string[]): Promise<unknown> {
  const opId = newOpId();
  const assigneeIds = [...task.assigneeIds.filter((x) => !remove.includes(x)), ...add.filter((x) => !task.assigneeIds.includes(x))];
  return outbox
    .enqueue({
      opId,
      kind: 'task.assignees',
      projectId: task.projectId,
      method: 'PATCH',
      url: `/api/tasks/${task.id}/assignees`,
      body: { opId, add, remove },
      overlay: { type: 'patch', taskId: task.id, fields: { assigneeIds } },
    })
    .catch(() => {});
}

/** P26: “Waits” as Delta */
export function changeDependencies(task: TaskDto, add: string[], remove: string[]) {
  const opId = newOpId();
  const dependsOn = [...task.dependsOn.filter((x) => !remove.includes(x)), ...add.filter((x) => !task.dependsOn.includes(x))];
  void outbox
    .enqueue({
      opId,
      kind: 'task.dependencies',
      projectId: task.projectId,
      method: 'PATCH',
      url: `/api/tasks/${task.id}/dependencies`,
      body: { opId, add, remove },
      overlay: { type: 'patch', taskId: task.id, fields: { dependsOn } },
    })
    .catch(() => {});
}

/**
 * Network error: output unknown – with same opId Repeat (the server then delivers the saved result) opId is in
 * the call `send`, which sends the same body every time it is repeated. Technical rejections (4xx) are not
 * repeated. (Only for the description, which saves serially.)
 */
export async function sendWithRetry<T>(send: () => Promise<T>, attempts = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await send();
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 0 || i >= attempts) throw err;
      await new Promise((r) => setTimeout(r, 400 * 2 ** i));
    }
  }
}

/* ── Briefing “Jobby at Work” Stage B: Meaningful and Undoing feedback (AF11/AF12) ────────────────────────────────────────────────────────── */

/** Current server status – a return check against it, not against the status at the click */
export const fresh = (task: TaskDto) => api.get<TaskDto>(`/api/tasks/${task.id}`);

/** opId of the last recorded change (for "undo" before sending) */
export const lastOp = () => lastOpId;

/**
 * Reopen as a checked counter-operation (server `POST /tasks/:id/reopen`): a repetition created by the
 * completion, still untouched, disappears with; an already processed repetition remains and is never quietly
 * deleted.
 */
export async function reopenTask(task: TaskDto): Promise<string | null> {
  const now = await fresh(task);
  if (!now.completedAt) return null;
  const r = await api.post<{ task: TaskDto; successor: 'removed' | 'kept' | null }>(`/api/tasks/${task.id}/reopen`, { opId: newOpId(), expectedVersion: now.version });
  upsertTask(task.projectId, r.task);
  return r.successor === 'kept' ? t('undo.successorKept', { title: now.title }) : null;
}

