import type { ProjectDto } from '@werft/contracts';
import type { OutboxEntry } from './outbox.js';

// Without static import of the starting basket (cycle realtime → sync → realtime); projectActions logs the source
let source: ((projectId: string) => OutboxEntry[]) | null = null;
export function setPendingSource(fn: (projectId: string) => OutboxEntry[]) {
  source = fn;
}

/**
 * Set project settings (outgoing basket `project.update`) over a server status, which is not yet confirmed.
 * Otherwise, the response or the live event of an earlier change will reset the visible setting for a short
 * time – and a quick follow-up change (e.g. twice “up”) will calculate on the old status and overwrite the
 * first one.
 */
export function withPendingProject<T extends Partial<ProjectDto>>(projectId: string, p: T, except?: string): T {
  const pending = (source?.(projectId) ?? []).filter((e) => e.kind === 'project.update' && e.opId !== except);
  if (!pending.length) return p;
  const next: Record<string, unknown> = { ...p };
  for (const e of pending) {
    const optimistic = (e.meta as { optimistic?: Record<string, unknown> } | undefined)?.optimistic;
    const patch = optimistic ?? ((e.body as { patch?: Record<string, unknown> }).patch ?? {});
    for (const [k, v] of Object.entries(patch)) if (k !== 'health') next[k] = v;
  }
  return next as T;
}
