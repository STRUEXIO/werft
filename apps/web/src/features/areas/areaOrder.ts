import type { AreaDto } from '@werft/contracts';
import { byPosition, keyBetween } from '@werft/domain';

export interface AreaEntry { id: string; position: string; area: AreaDto | null }

export function areaSiblings(areas: AreaDto[], parentId: string | null, generalPosition?: string | null): AreaEntry[] {
  const items: AreaEntry[] = areas.filter(a => a.parentId === parentId).map(area => ({ id: area.id, position: area.position, area })).sort(byPosition);
  if (parentId === null) {
    items.push({ id: 'allgemein', position: generalPosition ?? keyBetween(items.at(-1)?.position ?? null, null), area: null });
    items.sort(byPosition);
  }
  return items;
}

/** Sub-areas always follow their parental area; generally, they remain at the root level. */
export function sidebarTree(areas: AreaDto[], generalPosition?: string | null): (AreaEntry & { depth: number })[] {
  const walk = (parentId: string | null, depth: number): (AreaEntry & { depth: number })[] =>
    areaSiblings(areas, parentId, generalPosition).flatMap(entry => [{ ...entry, depth }, ...(entry.area ? walk(entry.id, depth + 1) : [])]);
  return walk(null, 0);
}
