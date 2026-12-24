import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BLUEPRINT_INDUSTRIES, type BlueprintIndustriesDto, type BlueprintIndustry } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Card } from '../../ui/ui.js';

const KEY = ['admin', 'blueprint-industries'] as const;

/**
 * ADR 0337: which industries the template catalog offers on this instance. Hiding only shortens the catalog – projects
 * created from such templates keep working, and general templates (without an industry) always stay.
 */
export function BlueprintIndustriesCard() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<BlueprintIndustriesDto>('/api/admin/blueprint-industries') });
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  const hidden = q.data.hidden;
  async function save(next: BlueprintIndustry[]) {
    const before = q.data!;
    const opId = newOpId();
    // the box flips at once; the answer of the server replaces it (or the old state returns)
    queryClient.setQueryData(KEY, { ...before, hidden: next });
    setBusy(true);
    try {
      queryClient.setQueryData(KEY, await api.put<BlueprintIndustriesDto>('/api/admin/blueprint-industries', { opId, hidden: next }));
      void queryClient.invalidateQueries({ queryKey: ['blueprints'] });
    } catch (x) {
      queryClient.setQueryData(KEY, before);
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  const toggle = (i: BlueprintIndustry, on: boolean) => void save(on ? hidden.filter((x) => x !== i) : [...hidden, i]);
  const industries = BLUEPRINT_INDUSTRIES.filter((i) => q.data.counts[i]);
  return (
    <Card>
      <div className="space-y-3" data-blueprint-industries-card="">
        <h2 className="text-lg font-semibold">{t('bpInd.title')}</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('bpInd.intro')}</p>
        <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
          {industries.map((i) => (
            <li key={i}>
              <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
                <input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={!hidden.includes(i)} disabled={busy} onChange={(e) => toggle(i, e.target.checked)} data-industry-toggle={i} />
                <span className="min-w-0 flex-1">{t(`bp.ind.${i}` as MessageKey)}</span>
                <span className="text-xs text-zinc-500">{t('bpInd.count', { n: q.data.counts[i] ?? 0 })}</span>
              </label>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-3 text-sm">
          <button type="button" className="text-[var(--color-accent-text)] underline disabled:opacity-50" disabled={busy || !hidden.length} onClick={() => void save([])}>
            {t('bpInd.all')}
          </button>
        </div>
        <p className="text-xs text-zinc-500">{t('bpInd.note')}</p>
      </div>
    </Card>
  );
}
