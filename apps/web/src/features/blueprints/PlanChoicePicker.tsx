import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PlanChoice } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { t } from '../../i18n/index.js';
import { Input } from '../../ui/ui.js';

export function PlanChoicePicker({ projectId, kinds, selected, onChange, single = false }: { projectId: string; kinds: PlanChoice['kind'][]; selected: { kind: PlanChoice['kind']; id: string }[]; onChange: (items: PlanChoice[]) => void; single?: boolean }) {
  const [search, setSearch] = useState(''), [query, setQuery] = useState('');
  const [known, setKnown] = useState<PlanChoice[]>([]);
  useEffect(() => { const timer = setTimeout(() => setQuery(search), 180); return () => clearTimeout(timer); }, [search]);
  const q = useQuery({ queryKey: ['p', projectId, 'planChoices', query], queryFn: () => api.get<{ items: PlanChoice[] }>(`/api/projects/${projectId}/plan/choices?q=${encodeURIComponent(query)}`) });
  useEffect(() => { if (q.data) setKnown(old => [...old.filter(x => !q.data!.items.some(y => y.kind === x.kind && y.id === x.id)), ...q.data.items]); }, [q.data]);
  const chosen = selected.map(ref => known.find(x => x.kind === ref.kind && x.id === ref.id) ?? { ...ref, title: t(`pmgr.kind.${ref.kind}`), version: 0 });
  return <div className="space-y-2" data-plan-choices="">
    <Input aria-label={t('pmgr.searchContents')} placeholder={t('pmgr.searchContents')} value={search} onChange={e => setSearch(e.target.value)} />
    {selected.length > 0 && <div className="flex flex-wrap gap-2">{chosen.map(x => <button type="button" className="min-h-11 max-w-full truncate rounded-lg bg-zinc-100 px-3 text-sm dark:bg-zinc-800" key={x.kind + x.id} onClick={() => onChange(chosen.filter(y => y.id !== x.id || y.kind !== x.kind))}>{x.title} ×</button>)}</div>}
    <div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-zinc-200 p-2 dark:border-zinc-700">
      {q.isPending && <p className="p-2 text-sm text-zinc-500">{t('common.loading')}</p>}
      {q.isError && <p role="alert" className="p-2 text-sm">{t('error.generic')}</p>}
      {q.data?.items.filter(x => kinds.includes(x.kind)).map(x => <label key={x.kind + x.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-zinc-100 dark:hover:bg-zinc-800"><input type="checkbox" checked={selected.some(y => y.kind === x.kind && y.id === x.id)} onChange={e => onChange(single ? e.target.checked ? [x] : [] : e.target.checked ? [...chosen.filter(y => y.id !== x.id || y.kind !== x.kind), x] : chosen.filter(y => y.id !== x.id || y.kind !== x.kind))} className="size-5 shrink-0 accent-[var(--color-accent)]" /><span className="min-w-0 text-sm"><span className="block break-words">{x.title}</span><span className="text-xs text-zinc-500">{t(`pmgr.kind.${x.kind}`)}</span></span></label>)}
    </div>
  </div>;
}
