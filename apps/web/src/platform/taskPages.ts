import { replaceEqualDeep, type InfiniteData } from '@tanstack/react-query';
import type { TaskDto, TaskPageDto } from '@werft/contracts';

type Pages = InfiniteData<TaskPageDto, string>;

// A live insertion can shift hundreds of rows across page boundaries. Comparing
// arrays by position would copy each shifted task and invalidate memoized rows.
export function shareTaskPages(previous: unknown, incoming: unknown): unknown {
  if (!previous || !incoming || previous === incoming) return incoming;
  const old = previous as Pages;
  const next = incoming as Pages;
  const byId = new Map<string, TaskDto>();
  for (const page of old.pages) for (const task of page.items) byId.set(task.id, task);

  let identical = old.pages.length === next.pages.length;
  const pages = next.pages.map((page, index) => {
    const before = old.pages[index];
    if (before === page) return page;
    let sameItems = before?.items.length === page.items.length;
    const items = page.items.map((task, i) => {
      // Fields such as counts can change without a new task version.
      const shared = replaceEqualDeep(byId.get(task.id), task);
      if (shared !== before?.items[i]) sameItems = false;
      return shared;
    });
    if (sameItems && before && page.cursor === before.cursor && page.next === before.next) return before;
    identical = false;
    return { ...page, items };
  });
  const pageParams = replaceEqualDeep(old.pageParams, next.pageParams);
  return identical && pageParams === old.pageParams ? old : { ...next, pages, pageParams };
}
