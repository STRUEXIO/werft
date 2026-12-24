import '../../i18n/deLazy.js';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ContactDto, ProviderBriefDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input } from '../../ui/ui.js';
import { Stars } from './ProvidersPage.js';

/** ADR 0348: Service providers of the workspace – names as proposals (schedule, material) */
export function useProviderNames(pid: string, enabled = true) {
  const q = useQuery({ queryKey: ['p', pid, 'providers'], queryFn: () => api.get<{ items: ProviderBriefDto[] }>(`/api/projects/${pid}/providers`), enabled, staleTime: 60_000, retry: false });
  return q.data?.items ?? [];
}

/** ADR 0351: contacts of the project (people tool) – organisation or name; empty without access to person data */
export function useContactNames(pid: string, enabled = true) {
  const q = useQuery({ queryKey: ['p', pid, 'people', 'list', ''], queryFn: () => api.get<{ items: ContactDto[] }>(`/api/projects/${pid}/people`), enabled, staleTime: 60_000, retry: false });
  return q.data?.items ?? [];
}

/** ADR 0351: suggestions for "Wer" and "Lieferant" – contacts of the project first, then the workspace directory */
export function usePartyHints(pid: string, enabled = true) {
  const providers = useProviderNames(pid, enabled);
  const contacts = useContactNames(pid, enabled);
  return useMemo(() => [...new Set([...contacts.map((c) => (c.organization || c.name).trim()), ...providers.map((p) => p.name)].filter(Boolean))], [contacts, providers]);
}

/** ADR 0348: Taking over service providers as contact in the project (company, contact person, trade, ways) */
export function ProviderPicker({ pid, areaId, onClose }: { pid: string; areaId: string | null; onClose: () => void }) {
  const items = useProviderNames(pid);
  const linked = new Set(useContactNames(pid).map((c) => c.provider?.id).filter(Boolean));
  const [find, setFind] = useState('');
  const [taken, setDone] = useState<Set<string>>(new Set());
  const done = new Set([...taken, ...linked] as string[]);
  const needle = find.trim().toLowerCase();
  const take = async (p: ProviderBriefDto) => {
    try {
      await api.post(`/api/projects/${pid}/people`, { opId: newOpId(), id: newUuid(), name: (p.contactName || p.name).slice(0, 200), organization: p.name.slice(0, 200), ...(p.trade ? { functionLabel: p.trade.slice(0, 80) } : {}), ...(p.email ? { email: p.email } : {}), ...(p.phone ? { phone: p.phone } : {}), providerId: p.id, ...(areaId ? { areaId } : {}) });
      setDone((s) => new Set(s).add(p.id));
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'people'] });
      toast(t('prov.taken', { name: p.name }));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    }
  };
  return (
    <Sheet open onClose={onClose} title={t('prov.fromDirectory')}>
      <div className="space-y-3" data-provider-picker="">
        <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder={t('prov.find')} aria-label={t('prov.find')} />
        {!items.length && <p className="text-sm text-zinc-500">{t('prov.noneHint')}</p>}
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {items
            .filter((p) => !needle || [p.name, p.trade, p.contactName].join(' ').toLowerCase().includes(needle))
            .map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2" data-provider-pick={p.name}>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{p.name}</span>
                  <span className="block text-xs text-zinc-500">{[p.trade, p.contactName].filter(Boolean).join(' · ')}</span>
                  <Stars value={p.rating} />
                </span>
                <Button disabled={done.has(p.id)} onClick={() => void take(p)} data-provider-take="">
                  {t(done.has(p.id) ? 'prov.takenShort' : 'prov.take')}
                </Button>
              </li>
            ))}
        </ul>
      </div>
    </Sheet>
  );
}
