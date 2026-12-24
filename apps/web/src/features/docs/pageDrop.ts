import type { PageDto } from '@werft/contracts';

export type PageDrop = { targetId: string | null; place: 'before' | 'inside' | 'after' };
export type PageMove = { parentId: string | null; beforeId: string | null };
const ordered = (pages: PageDto[], parentId: string | null) => pages.filter(p => p.parentId === parentId).sort((a, b) => a.position < b.position ? -1 : a.position > b.position ? 1 : a.id.localeCompare(b.id));

/** Berechnet ausschließlich gültige, wirksame Baumänderungen. Vor jedem Ablegen mit dem aktuellen Stand prüfen. */
export function pageDrop(pages: PageDto[], sourceId: string, drop: PageDrop): PageMove | null {
  const source = pages.find(p => p.id === sourceId);
  const target = drop.targetId ? pages.find(p => p.id === drop.targetId) : null;
  if (!source || source.version === 0 || source.archivedAt || (drop.targetId && (!target || target.version === 0 || target.archivedAt))) return null;
  if (target?.id === sourceId || (target && target.projectId !== source.projectId)) return null;
  // Ziel selbst und seine Vorfahren dürfen nicht im gezogenen Zweig liegen.
  const seen = new Set<string>();
  let ancestor = target;
  while (ancestor) {
    if (ancestor.id === sourceId || seen.has(ancestor.id)) return null;
    seen.add(ancestor.id);
    ancestor = pages.find(p => p.id === ancestor!.parentId);
  }
  const parentId = !target ? null : drop.place === 'inside' ? target.id : target.parentId;
  const siblings = ordered(pages, parentId).filter(p => p.id !== sourceId);
  const index = target ? siblings.findIndex(p => p.id === target.id) : -1;
  const beforeId = target && drop.place === 'before' ? target.id : target && drop.place === 'after' ? siblings[index + 1]?.id ?? null : null;
  if (source.parentId === parentId) {
    const current = ordered(pages, parentId);
    if ((current[current.findIndex(p => p.id === sourceId) + 1]?.id ?? null) === beforeId) return null;
  }
  return { parentId, beforeId };
}
