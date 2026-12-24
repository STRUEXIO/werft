import { newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import type { Overlay } from '../../platform/outbox.js';
import type { MessengerMessageDto } from '@werft/contracts';
import type { InfiniteData } from '@tanstack/react-query';
import { drafts } from '../../platform/drafts.js';

const refresh = () => { void queryClient.invalidateQueries({ queryKey: ['messenger'] }); };
outbox.register('messenger', { done: (entry, result) => {
  if (entry.overlay?.type === 'messengerMessage') {
    const { draftKey, draft } = entry.overlay;
    if (draftKey && drafts.get<string>(draftKey) === draft) drafts.replaceText(draftKey, '');
    const message = result as MessengerMessageDto;
    queryClient.setQueriesData<InfiniteData<{ items: MessengerMessageDto[]; before: number | null }>>({ queryKey: ['messenger'], predicate: q => q.queryKey[3] === message.conversationId && q.queryKey[4] === 'messages' && !q.queryKey[5] }, old => {
      if (!old || old.pages.some(p => p.items.some(m => m.id === message.id))) return old;
      return { ...old, pages: old.pages.map((p, i) => i === 0 ? { ...p, items: [...p.items, message] } : p) };
    });
  }
  refresh();
}, fail: (_e, err) => { refresh(); toast(err instanceof Error ? err.message : String(err), { kind: 'error' }); } });
export function change<T = unknown>(url: string, method: 'PUT' | 'POST' | 'PATCH' | 'DELETE', body: Record<string, unknown>, cid = 'messenger', overlay?: Overlay) {
  const opId = newOpId();
  return outbox.enqueue<T>({ opId, kind: 'messenger', projectId: cid, method, url: `/api/messenger${url}`, body: { ...body, opId }, overlay });
}
