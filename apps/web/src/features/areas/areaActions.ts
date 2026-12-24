import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { AreaDto, FolderDto, PageDto, TaskListDto, TopicDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { upsertArea, upsertFolder, upsertList, upsertPage, upsertTopic } from '../../platform/realtime.js';
import { storage } from '../../platform/storage.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';

/**
 * Areas and teams (package P14). Manage via the source basket (overlay on the snapshot); Assign content uses
 * the overlays of the respective tools. The selection "which area is open" applies to all tools per project and
 * is noted in the browser.
 */

const failed = (pid: string, err: unknown) => {
  void queryClient.invalidateQueries({ queryKey: keys.snapshot(pid) });
  if (err instanceof ApiError && err.status === 404) return;
  toast(t('sync.failed', { message: err instanceof Error ? err.message : t('task.failed') }), { kind: 'error' });
};

outbox.register('area.change', { done: (e, r) => upsertArea(e.projectId, r as AreaDto), fail: (e, err) => failed(e.projectId, err) });
outbox.register('area.move', {
  done: (e, r) => upsertArea(e.projectId, r as AreaDto),
  fail: (e, err) => {
    const current = err instanceof ApiError && err.code === 'version_conflict' ? err.body.current as AreaDto : null;
    const n = (e.meta?.rebases as number | undefined) ?? 0;
    if (current && n < 3) return { opId: newOpId(), body: { ...(e.body as object), expectedVersion: current.version }, meta: { rebases: n + 1 } };
    failed(e.projectId, err);
  },
});
outbox.register('area.dissolve', { done: (e) => void queryClient.invalidateQueries({ queryKey: keys.project(e.projectId) }), fail: (e, err) => failed(e.projectId, err) });
outbox.register('area.assign', {
  done: (e, r) => {
    const kind = (e.meta as { kind?: AssignKind } | undefined)?.kind;
    if (kind === 'list') upsertList(e.projectId, r as TaskListDto);
    else if (kind === 'folder') upsertFolder(e.projectId, r as FolderDto);
    else if (kind === 'page') upsertPage(e.projectId, r as PageDto);
    else if (kind === 'topic') upsertTopic(e.projectId, r as TopicDto);
  },
  fail: (e, err) => {
    void queryClient.invalidateQueries({ queryKey: keys.project(e.projectId) });
    failed(e.projectId, err);
  },
});

export type AssignKind = 'list' | 'folder' | 'page' | 'topic';

/** Is the area (or one above) “only for the team”? (P15) */
export function teamOnly(areas: AreaDto[], id: string | null): AreaDto | null {
  for (let a = id ? areas.find((x) => x.id === id) : undefined, n = 0; a && n < 10; a = a.parentId ? areas.find((x) => x.id === a!.parentId) : undefined, n++) {
    if (a.visibility === 'team') return a;
  }
  return null;
}

/* ---------- Selected area (per project, for all tools) ---------- */

/** 'all' = whole project, 'general' = without area, otherwise area ID */
export type AreaFilter = string;
const key = (pid: string) => `werft.area.${pid}`;
const listeners = new Set<() => void>();
const current = new Map<string, AreaFilter>();

export function getAreaFilter(pid: string): AreaFilter {
  if (!current.has(pid)) current.set(pid, storage.get<string>(key(pid)) ?? 'alle');
  return current.get(pid)!;
}
export function setAreaFilter(pid: string, v: AreaFilter) {
  current.set(pid, v);
  storage.set(key(pid), v);
  listeners.forEach((l) => l());
}

/**
 * 0.203.5: Selection in the area bar (click, also on the area already selected). Unlike `setAreaFilter` (also
 * for links with?area=...), it logs in to views with its own depth - the tray then leaves the open folder and
 * shows the top level of the selected area.
 */
const chosenListeners = new Set<(pid: string) => void>();
export function chooseArea(pid: string, v: AreaFilter) {
  setAreaFilter(pid, v);
  chosenListeners.forEach((l) => l(pid));
}
export function useAreaChosen(pid: string, fn: () => void) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    const l = (p: string) => p === pid && latest.current();
    chosenListeners.add(l);
    return () => void chosenListeners.delete(l);
  }, [pid]);
}
export function useAreaFilter(pid: string, areas: AreaDto[], generalHidden = false): AreaFilter {
  const v = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => getAreaFilter(pid),
  );
  // Without areas or with a now dissolved area: whole project
  if (!areas.length) return 'alle';
  if (generalHidden && v === 'allgemein') return 'alle';
  if (v !== 'alle' && v !== 'allgemein' && !areas.some((a) => a.id === v)) return 'alle';
  return v;
}

/** Area and sub-areas */
export function subtreeOf(areas: AreaDto[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const a of areas) if (a.parentId && out.has(a.parentId) && !out.has(a.id)) (out.add(a.id), (grew = true));
  }
  return out;
}

/** Does a content with this `areaId` fit to choose from? */
export function areaMatcher(areas: AreaDto[], filter: AreaFilter): (areaId: string | null) => boolean {
  if (filter === 'alle') return () => true;
  if (filter === 'allgemein') return (x) => !x;
  if (isExactArea(filter)) {
    const id = areaBase(filter);
    return (x) => x === id;
  }
  const set = subtreeOf(areas, filter);
  return (x) => !!x && set.has(x);
}

/**
 * 0.199.0: “only this level” – the effective filter then enters `!` at the end ()`<id>!`This makes the choice
 * without conversion in all tools, query keys and server views ()`areaScope`The area bar itself always gets the
 * pure choice (`areaBase`).
 */
export const isExactArea = (filter: AreaFilter) => filter.endsWith('!');
export const areaBase = (filter: AreaFilter): AreaFilter => (isExactArea(filter) ? filter.slice(0, -1) : filter);

/** Effective filter: `!` only if the selected area has sub-areas at all (otherwise the same – cache remains stable) */
export function scopedAreaFilter(areas: AreaDto[], filter: AreaFilter, includeSub: boolean): AreaFilter {
  if (includeSub || filter === 'alle' || filter === 'allgemein') return filter;
  return areas.some((a) => a.parentId === filter) ? `${filter}!` : filter;
}

/** New content lands in the selected area */
export const newAreaId = (filter: AreaFilter): string | null => (filter === 'alle' || filter === 'allgemein' ? null : areaBase(filter));

/* ---------- Include sub-areas (personal, per project; target: yes) ---------- */

const subKey = (pid: string) => `werft.areaSub.${pid}`;
const subCurrent = new Map<string, boolean>();
const subListeners = new Set<() => void>();
export function setAreaSubInclude(pid: string, v: boolean) {
  subCurrent.set(pid, v);
  storage.set(subKey(pid), v);
  subListeners.forEach((l) => l());
}
export function useAreaSubInclude(pid: string): boolean {
  return useSyncExternalStore(
    (fn) => {
      subListeners.add(fn);
      return () => void subListeners.delete(fn);
    },
    () => {
      if (!subCurrent.has(pid)) subCurrent.set(pid, storage.get<boolean>(subKey(pid)) ?? true);
      return subCurrent.get(pid)!;
    },
  );
}

/** ADR 0210: private area (always belongs to me – I don’t see strangers) */
export const isPrivateArea = (areas: AreaDto[], id: string | null): boolean => !!id && areas.find((a) => a.id === id)?.visibility === 'private';
/** My private area in this project (at most one) */
export const ownPrivateArea = (areas: AreaDto[], meId: string): AreaDto | undefined => areas.find((a) => a.visibility === 'private' && a.ownerId === meId);

/** Can I manage this area? (project management or management here or above; private: only me) */
export function canManageArea(areas: AreaDto[], areaId: string | null, meId: string, isProjectLead: boolean): boolean {
  const own = areaId ? areas.find((a) => a.id === areaId) : undefined;
  if (own?.visibility === 'private') return own.ownerId === meId;
  if (isProjectLead) return true;
  let cur = areaId ? areas.find((a) => a.id === areaId) : undefined;
  while (cur) {
    if (cur.members.some((m) => m.userId === meId && m.role === 'lead')) return true;
    cur = cur.parentId ? areas.find((a) => a.id === cur!.parentId) : undefined;
  }
  return false;
}

export const depthOf = (areas: AreaDto[], id: string | null): number => {
  let n = 0;
  let cur = id ? areas.find((a) => a.id === id) : undefined;
  while (cur && n < 10) (n++, (cur = cur.parentId ? areas.find((a) => a.id === cur!.parentId) : undefined));
  return n;
};

/* ---------- Selection “Move to area” (a window for all tools) ---------- */

export interface AssignTarget {
  kind: AssignKind;
  projectId: string;
  id: string;
  name: string;
  areaId: string | null;
}
let target: AssignTarget | null = null;
const pickListeners = new Set<() => void>();
export const areaPicker = {
  open(t: AssignTarget) {
    target = t;
    pickListeners.forEach((l) => l());
  },
  close() {
    target = null;
    pickListeners.forEach((l) => l());
  },
};
export function useAreaPicker(): AssignTarget | null {
  return useSyncExternalStore(
    (fn) => {
      pickListeners.add(fn);
      return () => void pickListeners.delete(fn);
    },
    () => target,
  );
}

/* ---------- In/out of the range bar (audit F15, per unit) ---------- */

const barKey = 'werft.areaBar.collapsed';
const barListeners = new Set<() => void>();
let barCollapsed: boolean | undefined;
export function setAreaBarCollapsed(v: boolean) {
  barCollapsed = v;
  storage.set(barKey, v);
  barListeners.forEach((l) => l());
}
export function useAreaBarCollapsed(): boolean {
  return useSyncExternalStore(
    (fn) => {
      barListeners.add(fn);
      return () => void barListeners.delete(fn);
    },
    () => (barCollapsed ??= storage.get<boolean>(barKey) ?? false),
  );
}
