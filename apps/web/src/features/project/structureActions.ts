import type { ProjectSnapshotDto, TaskListDto, TaskStatusDto } from '@werft/contracts';
import { keyBetween } from '@werft/domain';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { upsertList, upsertStatus } from '../../platform/realtime.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';
import { displayStore, type DisplayView } from './display.js';

/**
 * Structure of a project (package P4): Lists and Board columns. Everything about the starting basket (ADR
 * 0007); lists appear immediately as overlay, columns after confirmation (rarely changed, no offline need).
 */

export const listName = (l: Pick<TaskListDto, 'name'>) => l.name ?? t('list.default');

const failed = (err: unknown) => {
  toast(t('sync.failed', { message: err instanceof Error ? err.message : t('task.failed') }), { kind: 'error' });
};

const reloadStructure = (projectId: string) => void queryClient.invalidateQueries({ queryKey: keys.project(projectId) });

outbox.register('list.workflow', { done: e => reloadStructure(e.projectId), fail: (_e, err) => failed(err) });
outbox.register('list.display', {
  done: (e, r) => {
    upsertList(e.projectId, r as TaskListDto);
    const { scope, view } = e.meta as { scope: string; view: DisplayView };
    displayStore.setPersonal(scope, view, null);
  },
  fail: (e, err) => {
    if (err instanceof ApiError && err.code === 'version_conflict') upsertList(e.projectId, err.body.current as TaskListDto);
    // The draft remains personally stored; common changes are not overwritten.
    failed(err);
  },
});
outbox.register('list.create', { done: (e, r) => upsertList(e.projectId, r as TaskListDto), fail: (_e, err) => failed(err) });
outbox.register('list.update', {
  done: (e, r) => upsertList(e.projectId, r as TaskListDto),
  fail: (e, err) => {
    const current = err instanceof ApiError && err.code === 'version_conflict' ? (err.body.current as TaskListDto) : null;
    // Renaming/removing is an intention: to re-set and re-send (maximum three times)
    const meta = (e.meta ?? {}) as { rebases?: number };
    if (current && (meta.rebases ?? 0) < 3) return { opId: newOpId(), body: { ...(e.body as object), expectedVersion: current.version }, meta: { rebases: (meta.rebases ?? 0) + 1 } };
    if (current) upsertList(e.projectId, current);
    failed(err);
  },
});
outbox.register('list.merge', {
  done: (e, r) => {
    reloadStructure(e.projectId);
    const m = e.meta as { from: string; to: string };
    toast(t('list.merged', m));
    void r;
  },
  fail: (e, err) => {
    reloadStructure(e.projectId);
    failed(err);
  },
});
outbox.register('status.create', { done: (e, r) => upsertStatus(e.projectId, r as TaskStatusDto), fail: (_e, err) => failed(err) });
outbox.register('status.update', {
  done: (e, r) => upsertStatus(e.projectId, r as TaskStatusDto),
  fail: (e, err) => {
    const current = err instanceof ApiError && err.code === 'version_conflict' ? err.body.current as TaskStatusDto : null;
    const meta = e.meta as { colorBefore?: string | null; rebases?: number } | undefined;
    // A previously moved column has a new version, and you can apply color again unless someone has changed color.
    if (current && meta && current.color === meta.colorBefore && (meta.rebases ?? 0) < 3) {
      upsertStatus(e.projectId, current);
      return { opId: newOpId(), body: { ...(e.body as object), expectedVersion: current.version }, meta: { ...meta, rebases: (meta.rebases ?? 0) + 1 } };
    }
    if (current) upsertStatus(e.projectId, current);
    failed(err);
  },
});
outbox.register('status.remove', {
  done: (e, r) => {
    reloadStructure(e.projectId);
    // W-R05: Report partial processing honestly – the column remains with the remaining tasks
    const x = r as { moved: number; kept: number; removed: boolean } | undefined;
    if (x && !x.removed) toast(t('removeCol.partialDone', { moved: x.moved, kept: x.kept }), { ms: 10_000 });
  },
  fail: (e, err) => (reloadStructure(e.projectId), failed(err)),
});

/**
 * Create a list. With `id` (from the browser) you can immediately follow tasks into this list – the starting
 * basket sends strictly one after the other (Audit F04: first task in an empty area).
 */
export function createList(projectId: string, name: string, lists: TaskListDto[], areaId: string | null = null, id?: string): Promise<unknown> {
  const opId = newOpId();
  const list: TaskListDto = { id: id ?? `tmp-list-${opId}`, projectId, name, position: keyBetween(lists.at(-1)?.position ?? null, null), areaId, version: 0 };
  return outbox
    .enqueue({
      opId,
      kind: 'list.create',
      projectId,
      method: 'POST',
      url: `/api/projects/${projectId}/lists`,
      body: { opId, name, ...(id ? { id } : {}), ...(areaId ? { areaId } : {}) },
      overlay: { type: 'listCreate', list },
    })
    .catch(() => {});
}

export function renameList(list: TaskListDto, name: string) {
  const opId = newOpId();
  void outbox
    .enqueue({
      opId,
      kind: 'list.update',
      projectId: list.projectId,
      method: 'PATCH',
      url: `/api/lists/${list.id}`,
      body: { opId, expectedVersion: list.version, patch: { name } },
      overlay: { type: 'listPatch', listId: list.id, fields: { name } },
    })
    .catch(() => {});
}

/** Move the list to a place (menu "up/down") */
export function moveList(list: TaskListDto, ordered: TaskListDto[], to: number) {
  const others = ordered.filter((l) => l.id !== list.id);
  const prev = others[to - 1] ?? null;
  const next = others[to] ?? null;
  let position = list.position;
  try {
    position = keyBetween(prev?.position ?? null, next?.position ?? null);
  } catch {
    /* Servers are recalculating */
  }
  const opId = newOpId();
  void outbox
    .enqueue({
      opId,
      kind: 'list.update',
      projectId: list.projectId,
      method: 'POST',
      url: `/api/lists/${list.id}/move`,
      body: { opId, expectedVersion: list.version, ...(prev ? { afterId: prev.id } : next ? { beforeId: next.id } : {}) },
      overlay: { type: 'listPatch', listId: list.id, fields: { position } },
    })
    .catch(() => {});
}

export async function mergeList(source: TaskListDto, target: TaskListDto) {
  let mapping: Record<string, string> | undefined;
  if (source.ownWorkflow || target.ownWorkflow) {
    const snapshot = queryClient.getQueryData<ProjectSnapshotDto>(keys.snapshot(source.projectId)) ?? await api.get<ProjectSnapshotDto>(`/api/projects/${source.projectId}/snapshot`);
    const columns = (list: TaskListDto) => snapshot.statuses.filter(s => (s.listId ?? null) === (list.ownWorkflow ? list.id : null));
    const selected = await (await import('./ChooseListStatus.js')).chooseWorkflowMapping(columns(source), columns(target));
    if (!selected) return;
    mapping = selected;
  }
  const opId = newOpId();
  void outbox
    .enqueue({
      opId,
      kind: 'list.merge',
      projectId: source.projectId,
      method: 'POST',
      url: `/api/lists/${source.id}/merge`,
      body: { opId, targetListId: target.id, mapping },
      overlay: { type: 'listMerge', sourceId: source.id, targetId: target.id },
      meta: { from: listName(source), to: listName(target) },
    })
    .catch(() => {});
}

export function createStatus(projectId: string, name: string, listId?: string | null) {
  const opId = newOpId();
  void outbox.enqueue({ opId, kind: 'status.create', projectId, method: 'POST', url: `/api/projects/${projectId}/statuses`, body: { opId, name, listId } }).catch(() => {});
}

export function renameStatus(projectId: string, s: TaskStatusDto, name: string) {
  const opId = newOpId();
  queryClient.setQueryData(keys.snapshot(projectId), (old: { statuses: TaskStatusDto[] } | undefined) =>
    old ? { ...old, statuses: old.statuses.map((x) => (x.id === s.id ? { ...x, name } : x)) } : old,
  );
  void outbox
    .enqueue({ opId, kind: 'status.update', projectId, method: 'PATCH', url: `/api/statuses/${s.id}`, body: { opId, expectedVersion: s.version, patch: { name } } })
    .catch(() => {});
}

export function removeStatus(projectId: string, s: TaskStatusDto, target: TaskStatusDto, opts: { mode?: 'all' | 'allowed'; override?: { reason: string }; expectedPlan?: string } = {}) {
  const opId = newOpId();
  void outbox
    .enqueue({ opId, kind: 'status.remove', projectId, method: 'POST', url: `/api/statuses/${s.id}/remove`, body: { opId, targetStatusId: target.id, ...opts } })
    .catch(() => {});
}

/* ---------- P9: Sort columns, WIP limit, tools, status ---------- */

outbox.register('status.move', {
  done: (e, r) => upsertStatus(e.projectId, r as TaskStatusDto),
  fail: (e, err) => {
    // Moving is an intention: to put it on the new state and resend it (maximum three times)
    const current = err instanceof ApiError && err.code === 'version_conflict' ? (err.body.current as TaskStatusDto) : null;
    const n = ((e.meta ?? {}) as { rebases?: number }).rebases ?? 0;
    if (current && n < 3) return { opId: newOpId(), body: { ...(e.body as object), expectedVersion: current.version }, meta: { rebases: n + 1 } };
    reloadStructure(e.projectId);
    failed(err);
  },
});

const patchStatusLocally = (projectId: string, id: string, fields: Partial<TaskStatusDto>) =>
  queryClient.setQueryData(keys.snapshot(projectId), (old: { statuses: TaskStatusDto[] } | undefined) =>
    old
      ? { ...old, statuses: old.statuses.map((x) => (x.id === id ? { ...x, ...fields } : x)).sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0)) }
      : old,
  );

/** Set or remove WIP limit (zero) – a hint, no lock */
export function setWipLimit(projectId: string, s: TaskStatusDto, wipLimit: number | null) {
  patchStatusLocally(projectId, s.id, { wipLimit });
  const opId = newOpId();
  void outbox
    .enqueue({ opId, kind: 'status.move', projectId, method: 'PATCH', url: `/api/statuses/${s.id}`, body: { opId, expectedVersion: s.version, patch: { wipLimit } } })
    .catch(() => {});
}
