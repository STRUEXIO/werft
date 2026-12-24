import { useSyncExternalStore } from 'react';
import type { PresenceDto } from '@werft/contracts';

/**
 * Presence (package P9): who is currently in a project and which task is open. Fleeting – comes only via the
 * WebSocket, is not in the query cache and does not survive reloading me open? and redraw only when changing
 * that exact answer.
 */
class PresenceStore {
  private byProject = new Map<string, PresenceDto[]>();
  private listeners = new Set<() => void>();
  /** Own message – is sent again after each reconnection */
  mine: { projectId: string | null; taskId: string | null } = { projectId: null, taskId: null };
  meId: string | null = null;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  set(projectId: string, people: PresenceDto[]) {
    this.byProject.set(projectId, people);
    this.listeners.forEach((l) => l());
  }

  clear(projectId: string) {
    if (this.byProject.delete(projectId)) this.listeners.forEach((l) => l());
  }

  people(projectId: string): PresenceDto[] {
    return this.byProject.get(projectId) ?? NONE;
  }
}

const NONE: PresenceDto[] = [];
export const presence = new PresenceStore();

/** Other people in the project (without me) */
export function useOthersInProject(projectId: string): PresenceDto[] {
  const all = useSyncExternalStore(presence.subscribe, () => presence.people(projectId));
  return all.filter((p) => p.userId !== presence.meId);
}

/** Names of others who have this task open right now – as a string so that only changes are redrawn */
export function useViewers(projectId: string, taskId: string): string {
  return useSyncExternalStore(presence.subscribe, () =>
    presence
      .people(projectId)
      .filter((p) => p.userId !== presence.meId && p.taskIds.includes(taskId))
      .map((p) => p.name)
      .join('\n'),
  );
}
