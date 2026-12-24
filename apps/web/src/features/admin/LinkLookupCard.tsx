import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { LinkLookupDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Card } from '../../ui/ui.js';

const KEY = ['admin', 'link-lookup'] as const;

/** ADR 0318: may Werft fetch link addresses (title suggestion, link check)? A decision of the instance, default off. */
export function LinkLookupCard() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<LinkLookupDto>('/api/admin/link-lookup') });
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  async function set(enabled: boolean) {
    setBusy(true);
    try {
      queryClient.setQueryData(KEY, await api.put<LinkLookupDto>('/api/admin/link-lookup', { opId: newOpId(), enabled }));
      void queryClient.invalidateQueries({ queryKey: keys.me });
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <div className="space-y-3" data-link-lookup={q.data.enabled ? 'on' : 'off'}>
        <h2 className="text-lg font-semibold">{t('linkLookup.title')}</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('linkLookup.intro')}</p>
        <ul className="list-disc space-y-1 pl-4 text-sm text-zinc-600 dark:text-zinc-400">
          <li>{t('linkLookup.point1')}</li>
          <li>{t('linkLookup.point2')}</li>
          <li>{t('linkLookup.point3')}</li>
        </ul>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={q.data.enabled} disabled={busy} onChange={(e) => void set(e.target.checked)} data-link-lookup-toggle="" />
          <span>{t('linkLookup.toggle')}</span>
        </label>
      </div>
    </Card>
  );
}
