import { api, newOpId, newUuid, ApiError } from '../../platform/api.js';
import { useMe, queryClient } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { useEffect, useState } from 'react';
import { useOutboxEntries } from '../../platform/outbox.js';
import { storage } from '../../platform/storage.js';
export { api, newOpId, newUuid };
export const usePlannerUser = () => useMe().data?.user.id ?? '';
export const plannerError = (e: unknown) => (e instanceof ApiError ? e.body : undefined);
export const plannerWrite = (method: 'PUT' | 'DELETE', url: string, body: { opId: string; [key: string]: unknown }) =>
  outbox.enqueue({ opId: body.opId, kind: 'planning.save', projectId: '', method, url, body });
type Draft = { id: string; body: Record<string, unknown>; error: string; pending: boolean };
const draftKey = (userId: string) => 'planning.drafts.' + userId;
const drafts = (userId: string) => storage.get<Draft[]>(draftKey(userId)) ?? [];
export function removePlannerDraft(id: string) {
  const userId = outbox.getUser();
  if (userId)
    storage.set(
      draftKey(userId),
      drafts(userId).filter((d) => d.id !== id),
    );
  window.dispatchEvent(new Event('planning-drafts'));
}
export function usePlannerDrafts() {
  const userId = usePlannerUser();
  const [saved, setSaved] = useState<Draft[]>([]);
  const pending = useOutboxEntries(outbox)
    .filter((e) => e.kind === 'planning.save' && e.method === 'PUT' && e.url.includes('/blocks/'))
    .map((e) => ({ id: e.opId, body: e.body as Record<string, unknown>, error: '', pending: true }));
  useEffect(() => {
    const update = () => setSaved(drafts(userId));
    update();
    window.addEventListener('planning-drafts', update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener('planning-drafts', update);
      window.removeEventListener('storage', update);
    };
  }, [userId]);
  return [...saved, ...pending];
}
outbox.register('planning.save', {
  done() {
    void queryClient.invalidateQueries({ queryKey: ['planning'] });
  },
  fail(e, error) {
    if (e.method === 'PUT' && e.url.includes('/blocks/')) {
      storage.set(draftKey(e.userId), [
        ...drafts(e.userId).filter((d) => d.id !== e.opId),
        { id: e.opId, body: e.body as Record<string, unknown>, error: (error as Error).message, pending: false },
      ]);
      window.dispatchEvent(new Event('planning-drafts'));
    }
    void queryClient.invalidateQueries({ queryKey: ['planning'] });
  },
});
