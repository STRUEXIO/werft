import { api, newOpId } from './api.js';

/**
 * Briefing “Joy of Work” AF14: remember explicitly opening a content (“Continue working” in the lobby).
 * Sparing: once per content and half a minute at most, only type, ID and if applicable the open area (e.g.
 * comments) – never text or drafts.
 */
const last = new Map<string, number>();
export function touchRecent(kind: 'task' | 'page' | 'file' | 'topic', id: string, context?: string | null) {
  if (!id || id.startsWith('tmp-')) return;
  const key = `${kind}:${id}:${context ?? ''}`;
  const now = Date.now();
  if ((last.get(key) ?? 0) > now - 30_000) return;
  last.set(key, now);
  void api.post('/api/me/recent', { opId: newOpId(), kind, id, context: context ?? null }).catch(() => {});
}
