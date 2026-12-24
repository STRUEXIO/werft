import type { TaskDto } from '@werft/contracts';
import { useSyncExternalStore } from 'react';

/**
 * ADR 0115: “Finish and create the next step ...” opens a small draft (start package: only this memory; the
 * window itself is loaded only when opened). `onCreated` gets the new task (for example, to open).
 */
export interface NextStepRequest {
  task: TaskDto;
  onCreated?: (next: TaskDto) => void;
}

let current: NextStepRequest | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openNextStep(task: TaskDto, onCreated?: (next: TaskDto) => void) {
  current = { task, ...(onCreated ? { onCreated } : {}) };
  emit();
}

export function closeNextStep() {
  current = null;
  emit();
}

export function useNextStep(): NextStepRequest | null {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => current,
  );
}
