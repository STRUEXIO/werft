import type { TaskDto, TaskStatusDto } from '@werft/contracts';

export const LIST_SORTS = ['position', 'title', 'due', 'status'] as const;
export type ListSort = typeof LIST_SORTS[number];
export interface ListOrder { sort: ListSort; dir: 'asc' | 'desc' }
export const MANUAL_ORDER: ListOrder = { sort: 'position', dir: 'asc' };
export function listOrder(value: unknown): ListOrder {
  if (!value || typeof value !== 'object') return MANUAL_ORDER;
  const v = value as Partial<ListOrder>;
  return LIST_SORTS.includes(v.sort as ListSort) && (v.dir === 'asc' || v.dir === 'desc') ? { sort: v.sort!, dir: v.dir } : MANUAL_ORDER;
}
/** Server bestimmt die Seiten; lokale Änderungen bleiben bis zum Live-Abgleich an der passenden Stelle. */
export function orderListTasks(items: TaskDto[], order: ListOrder, statuses: TaskStatusDto[]): TaskDto[] {
  if (order.sort === 'position') return items;
  const ranks = new Map(statuses.map(s => [s.id, s.position]));
  const direction = order.dir === 'desc' ? -1 : 1;
  return [...items].sort((a, b) => {
    let cmp = 0;
    if (order.sort === 'title') cmp = a.title.toLocaleLowerCase().localeCompare(b.title.toLocaleLowerCase());
    if (order.sort === 'status') { const left = ranks.get(a.statusId) ?? '', right = ranks.get(b.statusId) ?? ''; cmp = left === right ? 0 : left < right ? -1 : 1; }
    if (order.sort === 'due') {
      if (!a.dueDate || !b.dueDate) return a.dueDate === b.dueDate ? a.id.localeCompare(b.id) : a.dueDate ? -1 : 1;
      cmp = a.dueDate.localeCompare(b.dueDate);
    }
    return cmp * direction || (a.position === b.position ? 0 : a.position < b.position ? -1 : 1) || a.id.localeCompare(b.id);
  });
}
