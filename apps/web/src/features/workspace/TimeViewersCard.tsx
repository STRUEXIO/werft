import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MemberDto, TimeViewerDto } from '@werft/contracts';
import { formatDate, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Field, Select } from '../../ui/ui.js';

/** F12 (ADR 0288): who may evaluate times across all projects of this workspace (e.g. accounting) */
export function TimeViewersCard({ workspaceId, members, kind = 'time' }: { workspaceId: string; members: MemberDto[]; kind?: 'time' | 'capacity' }) {
  // F11 (ADR 0289): the same card grants "plan capacity"
  const path = kind === 'time' ? 'time-viewers' : 'capacity-viewers';
  const k = (s: string) => `${kind === 'time' ? 'timeViewers' : 'capacityViewers'}.${s}` as MessageKey;
  const attr = kind === 'time' ? 'time-viewer' : 'capacity-viewer';
  const key = [path, workspaceId];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ items: TimeViewerDto[] }>(`/api/workspaces/${workspaceId}/${path}`) });
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const items = q.data?.items ?? [];
  const candidates = members.filter((m) => !m.suspended && m.role !== 'guest' && !items.some((i) => i.userId === m.userId));
  async function change(userId: string, on: boolean) {
    setBusy(true);
    try {
      const url = `/api/workspaces/${workspaceId}/${path}/${encodeURIComponent(userId)}`;
      const r = on ? await api.put<{ items: TimeViewerDto[] }>(url, { opId: newOpId() }) : await api.del<{ items: TimeViewerDto[] }>(url, { opId: newOpId() });
      queryClient.setQueryData(key, r);
      setPick('');
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <div className="space-y-3" {...{ [`data-${attr}s`]: '' }}>
        <h2 className="text-lg font-semibold">{t(k('title'))}</h2>
        <p className="text-sm text-zinc-500">{t(k('intro'))}</p>
        {items.length > 0 ? (
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {items.map((i) => (
              <li key={i.userId} className="flex flex-wrap items-center gap-2 py-2" {...{ [`data-${attr}`]: i.userId }}>
                <span className="min-w-0 flex-1"><span className="block break-words font-medium">{i.name}</span><span className="block text-xs text-zinc-500">{t(k('since'), { date: formatDate(i.grantedAt), by: i.grantedBy ?? '—' })}</span></span>
                <Button busy={busy} onClick={() => void change(i.userId, false)}>{t(k('revoke'))}</Button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm">{t(k('none'))}</p>}
        {candidates.length > 0 && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (pick) void change(pick, true); }}>
            <Field label={t(k('add'))}>
              <Select value={pick} onChange={(e) => setPick(e.target.value)} {...{ [`data-${attr}-pick`]: '' }}>
                <option value="">{t(k('choose'))}</option>
                {candidates.map((m) => <option key={m.userId} value={m.userId}>{m.name} ({m.email})</option>)}
              </Select>
            </Field>
            <Button type="submit" variant="primary" busy={busy} disabled={!pick}>{t(k('grant'))}</Button>
          </form>
        )}
      </div>
    </Card>
  );
}
