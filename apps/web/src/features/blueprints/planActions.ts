import { outbox } from '../../platform/sync.js';
import { newOpId } from '../../platform/api.js';
import { drafts } from '../../platform/drafts.js';

export function planWrite<T = unknown>(projectId: string, url: string, body: object, method: 'POST' | 'PUT' = 'POST', draftKey?: string): Promise<T> {
  const opId = newOpId();
  if (draftKey) {
    const saved = drafts.get<object>(draftKey);
    if (saved) drafts.set(draftKey, { ...saved, pending: opId });
  }
  return outbox.enqueue<T>({ opId, kind: 'plan.write', projectId, method, url, body: { ...body, opId }, ...(draftKey ? { meta: { draftKey } } : {}) });
}
