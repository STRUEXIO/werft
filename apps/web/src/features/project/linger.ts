import { useSyncExternalStore } from 'react';
import type { TaskDto } from '@werft/contracts';

/**
 * Briefing “Joy of Work” AF02: Don’t surprisingly move the next checkbox under the mouse cursor. A just
 * checked-off task remains in place until the pointer leaves the list (or after a few seconds) – then the
 * others move. purely local, only for your own action; foreign changes take effect immediately.
 */
const HOLD_MS = 5000;
let entries = new Map<string, TaskDto>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
const emit = () => {
  entries = new Map(entries);
  for (const l of listeners) l();
};

/**
 * Stage D (Quick List scenario): If you click on a previously checked-off, still standing task again, you need
 * the server status after the completion (version, time) – the snapshot in the line is older and led to a
 * silent version conflict.
 */
const confirmed = new Map<string, Promise<TaskDto | undefined>>();

/** Remember to do; `latestDone()` then delivers the confirmed status */
export function trackDone(id: string, done: Promise<unknown>) {
  confirmed.set(
    id,
    done.then(
      (r) => (r && typeof r === 'object' && 'version' in r ? (r as TaskDto) : undefined),
      () => undefined,
    ),
  );
}

/** Confirmed status after your own completion (wait if it is still running) */
export async function latestDone(task: TaskDto): Promise<TaskDto> {
  const r = await confirmed.get(task.id);
  confirmed.delete(task.id);
  return r && r.version >= task.version ? r : task;
}

export function linger(task: TaskDto) {
  entries.set(task.id, { ...task, completedAt: task.completedAt ?? new Date().toISOString() });
  clearTimeout(timers.get(task.id));
  timers.set(task.id, setTimeout(() => release([task.id]), HOLD_MS));
  emit();
}

/** Share (pointer leaves the list, reopened, time expired) */
export function release(ids?: string[]) {
  const which = ids ?? [...entries.keys()];
  let changed = false;
  for (const id of which) {
    if (entries.delete(id)) changed = true;
    clearTimeout(timers.get(id));
    timers.delete(id);
  }
  if (changed) emit();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const NONE: TaskDto[] = [];
let cache = { src: entries, byList: new Map<string, TaskDto[]>() };

/** Still visible, recently completed tasks of a list */
export function useLingering(listId: string): TaskDto[] {
  const all = useSyncExternalStore(subscribe, () => entries);
  if (cache.src !== all) cache = { src: all, byList: new Map() };
  let mine = cache.byList.get(listId);
  if (!mine) {
    mine = [...all.values()].filter((x) => x.listId === listId);
    cache.byList.set(listId, mine.length ? mine : NONE);
  }
  return mine.length ? mine : NONE;
}

/** Open tasks plus just completed tasks in their old place (positions can be sorted byte-by-byte) */
export function withLingering(tasks: TaskDto[], lingering: TaskDto[]): TaskDto[] {
  if (!lingering.length) return tasks;
  const known = new Set(tasks.map((x) => x.id));
  const extra = lingering.filter((x) => !known.has(x.id));
  if (!extra.length) return tasks;
  return [...tasks, ...extra].sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0));
}
