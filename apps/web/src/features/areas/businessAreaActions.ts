import { useMemo } from 'react';
import type { BusinessAreaMoveResult } from '@werft/contracts';
import { newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { keys, queryClient } from '../../platform/queries.js';
import { useOutboxEntries } from '../../platform/outbox.js';
import { toast } from '../../platform/toast.js';
import { offerUndo } from '../../platform/undo.js';
import { t } from '../../i18n/index.js';
import type { BusinessContent } from './ContentAreaDrag.js';
for (const kind of ['event', 'contact', 'intake', 'topic', 'journal'] as const) outbox.register(`businessArea.${kind}`, {
  done: e => { void queryClient.invalidateQueries({ queryKey: keys.project(e.projectId) }); },
  fail: (e, error) => {
    void queryClient.invalidateQueries({ queryKey: keys.project(e.projectId) });
    toast(error instanceof Error ? error.message : t('error.generic'), { kind: 'error' });
  },
});
export function useBusinessAreaItems<T extends { id: string; areaId: string | null }>(projectId: string, kind: BusinessContent['kind'], items: T[]): T[] {
  const entries = useOutboxEntries(outbox, projectId);
  return useMemo(() => {
    let result = items;
    for (const entry of entries) {
      const o = entry.overlay;
      if (o?.type === 'businessAreaMove' && o.kind === kind) result = result.map(item => o.ids.includes(item.id) ? { ...item, areaId: o.areaId, ...(o.assigneeId !== undefined ? { assigneeId: o.assigneeId } : {}) } : item);
    }
    return result;
  }, [items, entries, kind]);
}
export function moveBusinessArea(content: BusinessContent, areaId: string | null, options: { scope?: 'one' | 'following'; events?: { id: string; version: number; areaId: string | null }[]; assigneeId?: string | null; losesAccess?: boolean } = {}) {
  const { item, kind, projectId } = content;
  const url = kind === 'contact' ? `/api/projects/${projectId}/people/${item.id}/area-move` : `/api/${kind === 'event' ? 'events' : kind === 'topic' ? 'topics' : kind === 'journal' ? 'journal' : 'intake'}/${item.id}/area-move`;
  const opId = newOpId();
  const expectedEvents = options.events ?? [{ id: item.id, version: item.version, areaId: item.areaId }];
  const body = { opId, expectedVersion: item.version, sourceAreaId: item.areaId, areaId, ...(kind === 'event' ? { scope: options.scope ?? 'one', expectedEvents } : {}), ...(kind === 'intake' && options.assigneeId !== undefined ? { assigneeId: options.assigneeId } : {}) };
  const done = outbox.enqueue<BusinessAreaMoveResult>({ opId, kind: `businessArea.${kind}`, projectId, method: 'POST', url, body, overlay: { type: 'businessAreaMove', kind, ...(content.kind === 'journal' ? {journal:content.item} : {}), ids: kind === 'event' ? expectedEvents.map(e => e.id) : [item.id], areaId, ...(kind === 'intake' && options.assigneeId !== undefined ? { assigneeId: options.assigneeId } : {}) } });
  if (options.losesAccess) { void done.then(() => toast(t('businessArea.handedOff')), () => {}); return; }
  offerUndo(t('contentArea.moved'), [{ opId, done, revert: async () => {
    const result = await done;
    const root = result.items.find(e => e.id === item.id)!;
    const inverse = { opId: newOpId(), expectedVersion: root.version, sourceAreaId: areaId, areaId: item.areaId,
      ...(kind === 'event' ? { scope: options.scope ?? 'one', expectedEvents: result.items, targetAreas: expectedEvents.map(e => ({ id: e.id, areaId: e.areaId })) } : {}),
      ...(content.kind === 'intake' ? { assigneeId: content.item.assigneeId } : {}),
    };
    await outbox.enqueue({ opId: inverse.opId, kind: `businessArea.${kind}`, projectId, method: 'POST', url, body: inverse });
    return null;
  } }]);
  void done.catch(() => {});
}
