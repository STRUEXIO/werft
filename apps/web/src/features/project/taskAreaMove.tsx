import { lazy, Suspense, useSyncExternalStore } from 'react';
import type { TaskDto } from '@werft/contracts';

export type TaskAreaRequest = { task: TaskDto; areaId?: string | null };
let current: TaskAreaRequest | null = null;
const listeners = new Set<() => void>();
export function openTaskAreaMove(task: TaskDto, areaId?: string | null) {
  current = { task, ...(areaId !== undefined ? { areaId } : {}) };
  listeners.forEach(fn => fn());
}
export function closeTaskAreaMove() { current = null; listeners.forEach(fn => fn()); }
const Dialog = lazy(() => import('./TaskAreaMoveDialog.js').then(module => ({ default: module.TaskAreaMoveDialog })));
export function TaskAreaMoveHost({ projectId }: { projectId: string }) {
  const request = useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => current);
  return request?.task.projectId === projectId ? <Suspense fallback={null}><Dialog key={`${request.task.id}:${request.areaId}`} request={request} /></Suspense> : null;
}
