import { api, newOpId } from './api.js';

/**
 * Briefing „Arbeitsfreude“ AF14: ausdrückliches Öffnen eines Inhalts merken („Weiterarbeiten“ in der Lobby). Sparsam:
 * höchstens einmal je Inhalt und halber Minute, nur Art, ID und ggf. der geöffnete Bereich (z. B. Kommentare) – nie
 * Text oder Entwürfe. Fehler sind egal (bestmöglich).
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
