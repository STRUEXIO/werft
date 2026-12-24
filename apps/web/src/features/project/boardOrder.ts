import type { TaskDto } from '@werft/contracts';

/**
 * ADR 0172: sorting for all columns. Cards with board position by key, old stock without position thereafter in
 * list order (like the server when redistributing).
 */
export function boardCompare(listIndex: Map<string, number>) {
  return (a: TaskDto, b: TaskDto) => {
    const x = a.boardPosition;
    const y = b.boardPosition;
    if (x != null && y != null && x !== y) return x < y ? -1 : 1;
    if (x != null && y == null) return -1;
    if (x == null && y != null) return 1;
    if (x == null) {
      const li = (listIndex.get(a.listId) ?? 99) - (listIndex.get(b.listId) ?? 99);
      if (li) return li;
      if (a.position !== b.position) return a.position < b.position ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
}

/**
 * ADR 0172 (W-R01): Inserts from the geometry – a calculation for line and deposit without The one drawn, the
 * center of which is above the pointer.
 */
export function dropIndex(centers: number[], y: number): number {
  let i = 0;
  while (i < centers.length && centers[i]! < y) i++;
  return i;
}
