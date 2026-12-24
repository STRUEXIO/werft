import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { DetailDefaultDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Card } from '../../ui/ui.js';

const KEY = ['admin', 'detail-default'] as const;

/** ADR 0360: how detail views open for people who have not chosen themselves – side panel or full screen */
export function DetailDefaultCard() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<DetailDefaultDto>('/api/admin/detail-default') });
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  async function set(mode: 'sheet' | 'full') {
    setBusy(true);
    try {
      queryClient.setQueryData(KEY, await api.put<DetailDefaultDto>('/api/admin/detail-default', { opId: newOpId(), mode }));
      void queryClient.invalidateQueries({ queryKey: keys.me });
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <div className="space-y-3" data-detail-default={q.data.mode}>
        <h2 className="text-lg font-semibold">{t('detailDefault.title')}</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('detailDefault.intro')}</p>
        <div className="flex flex-wrap gap-4 text-sm">
          {(['sheet', 'full'] as const).map((m) => (
            <label key={m} className="flex min-h-11 items-center gap-2">
              <input type="radio" name="detail-default" checked={q.data.mode === m} disabled={busy} onChange={() => void set(m)} data-detail-default-pick={m} />
              <span>{t(m === 'full' ? 'look.detailFull' : 'look.detailSheet')}</span>
            </label>
          ))}
        </div>
      </div>
    </Card>
  );
}
