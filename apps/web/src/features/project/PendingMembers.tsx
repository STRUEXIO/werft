import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { t } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { useOutboxEntries } from '../../platform/outbox.js';
import { toast } from '../../platform/toast.js';
import { Button, Select } from '../../ui/ui.js';
import { DetailSection } from '../../ui/DetailSection.js';

type Pending = { id: string; email: string; assigned: boolean; expiresAt: string };
const key = (id: string) => ['p', id, 'pending-members'];
outbox.register('project.invitation', {
  done: e => { void queryClient.invalidateQueries({ queryKey: key(e.projectId) }); },
  fail: (_e, error) => { toast((error as Error).message, { kind: 'error' }); },
});

export function PendingMembers({ projectId }: { projectId: string }) {
  const q = useQuery({ queryKey: key(projectId), queryFn: () => api.get<{ items: Pending[] }>(`/api/projects/${projectId}/pending-members`) });
  const pending = useOutboxEntries(outbox, projectId).filter(e => e.kind === 'project.invitation');
  const [pick, setPick] = useState('');
  const rows = (q.data?.items ?? []).map(row => {
    const change = [...pending].reverse().find(e => e.url.endsWith(`/${row.id}`));
    return change ? { ...row, assigned: change.method === 'PUT' } : row;
  });
  const available = rows.filter(r => !r.assigned);
  async function change(id: string, add: boolean) {
    const opId = newOpId();
    setPick('');
    await outbox.enqueue({ opId, kind: 'project.invitation', projectId, method: add ? 'PUT' : 'DELETE', url: `/api/projects/${projectId}/pending-members/${id}`, body: { opId } }).catch(() => {});
  }
  if (q.error) return <p role="alert" className="text-sm text-red-600">{t('pending.loadError')}</p>;
  if (!rows.length) return null;
  return <DetailSection id="members-pending" title={t('pending.title')}>
    <p className="text-xs text-zinc-500">{t('pending.hint')}</p>
    {available.length > 0 && <div className="grid min-w-0 grid-cols-1 gap-3">
      <Select className="min-w-0 w-full" aria-label={t('pending.pick')} value={pick} onChange={e => setPick(e.target.value)}>
        <option value="">{t('pending.pick')}</option>
        {available.map(r => <option key={r.id} value={r.id}>{r.email}</option>)}
      </Select>
      {pick && <p className="break-all text-sm text-zinc-600 dark:text-zinc-300">{available.find(r => r.id === pick)?.email}</p>}
      <Button className="justify-self-start" disabled={!pick} onClick={() => void change(pick, true)}>{t('pending.add')}</Button>
    </div>}
    <ul>{rows.filter(r => r.assigned).map(r => <li key={r.id} className="flex flex-wrap items-center gap-2 py-1 text-sm">
      <span className="min-w-0 flex-1 break-all">{r.email}<span className="block text-xs text-zinc-500">{t('pending.waiting')}</span></span>
      <Button variant="ghost" disabled={pending.some(e => e.url.endsWith(`/${r.id}`))} onClick={() => void change(r.id, false)} aria-label={t('pending.removeName', { email: r.email })}>{t('pending.remove')}</Button>
    </li>)}</ul>
  </DetailSection>;
}
