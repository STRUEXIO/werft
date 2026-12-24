import { useInfiniteQuery } from '@tanstack/react-query';
import type { JournalEntryDto } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { useOutboxEntries } from '../../platform/outbox.js';
import { outbox } from '../../platform/sync.js';
import { journalKey } from './journalActions.js';
export function useJournal(pid: string, archived = false, enabled = true, opts: { area?: string; kind?: string; q?: string; from?: string; until?: string; author?: string; internal?: string } = {}) {
  const q = useInfiniteQuery({ queryKey: [...journalKey(pid), 'list', archived, opts], initialPageParam: '', queryFn: ({ pageParam }) => api.get<{ items: JournalEntryDto[]; next: string | null }>(`/api/projects/${pid}/journal?${new URLSearchParams({ archived: archived ? '1' : '0', ...opts, ...(pageParam ? { after: pageParam } : {}) })}`), getNextPageParam: last => last.next ?? undefined, enabled });
  const pending = useOutboxEntries(outbox, pid);
  const items = new Map((q.data?.pages.flatMap(page => page.items) ?? []).map(x => [x.id, x]));
  for (const e of pending) {
    const o=e.overlay;
    if(o?.type==='journal')items.set(o.entry.id,o.entry);
    else if(o?.type==='businessAreaMove' && o.kind==='journal' && o.journal)items.set(o.journal.id,{...o.journal,areaId:o.areaId});
  }
  return { ...q, items: [...items.values()].filter(x => x.archived === archived).sort((a,b) => b.occurredOn.localeCompare(a.occurredOn) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)), pending };
}
