import { lazy, Suspense, useSyncExternalStore } from 'react';
import type { ProjectSnapshotDto } from '@werft/contracts';
import { keys, queryClient } from '../../platform/queries.js';

/**
 * ADR 0210: Tasks that move across the private domain (list selection in the details, drag to another list,
 * move to list, multiple selection), move only after query – such as move to domain. A query for all paths:
 * `crossingOk` immediately gives `true` if no border is crossed. The window with texts loads only when it is
 * needed (start package).
 */

export type CrossingAsk = { kind: 'publish' | 'hide'; count: number; areaName: string | null; resolve: (ok: boolean) => void };
let current: CrossingAsk | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Is the list in a private area? (The one I see is the only one I see.) */
function privateList(snap: ProjectSnapshotDto, listId: string): boolean {
  const list = snap.lists.find((l) => l.id === listId);
  return !!list?.areaId && snap.areas.find((a) => a.id === list.areaId)?.visibility === 'private';
}

export function crossingOk(projectId: string, fromListIds: string[], toListId: string): Promise<boolean> {
  const snap = queryClient.getQueryData<ProjectSnapshotDto>(keys.snapshot(projectId));
  if (!snap) return Promise.resolve(true);
  return crossingAreaOk(projectId, fromListIds, snap.lists.find(list => list.id === toListId)?.areaId ?? null);
}

export function crossingAreaOk(projectId: string, fromListIds: string[], areaId: string | null): Promise<boolean> {
  const snap = queryClient.getQueryData<ProjectSnapshotDto>(keys.snapshot(projectId));
  if (!snap) return Promise.resolve(true);
  const to = !!areaId && snap.areas.find(area => area.id === areaId)?.visibility === 'private';
  const crossing = fromListIds.filter(id => privateList(snap, id) !== to);
  if (!crossing.length) return Promise.resolve(true);
  const areaName = areaId ? (snap.areas.find(area => area.id === areaId)?.name ?? null) : null;
  current?.resolve(false);
  return new Promise((resolve) => {
    current = { kind: to ? 'hide' : 'publish', count: crossing.length, areaName, resolve };
    emit();
  });
}

export function settleCrossing(ok: boolean) {
  const ask = current;
  current = null;
  emit();
  ask?.resolve(ok);
}

const Dialog = lazy(() => import('./PrivateCrossingDialog.js').then((m) => ({ default: m.PrivateCrossingDialog })));

/** Once involved in the project framework */
export function PrivateCrossingHost() {
  const ask = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => current,
  );
  return ask ? (
    <Suspense fallback={null}>
      <Dialog ask={ask} />
    </Suspense>
  ) : null;
}
