import { useState } from 'react';
import { t } from '../../i18n/index.js';

export type SchedulePreview = { signature: string; moves: { taskId: string }[]; impacts: { taskId: string; title: string; fixed: boolean; from: string | null; to: string | null; startFrom: string | null; startTo: string | null; bufferBefore: number | null; bufferAfter: number | null }[]; conflicts: { taskId: string; predecessorId: string; title: string; predecessorTitle: string }[]; unresolved: string[] };

export function ScheduleImpacts({ data }: { data: SchedulePreview }) {
  const [query, setQuery] = useState('');
  const [onlyBlocked, setOnlyBlocked] = useState(false);
  const unresolved = new Set(data.unresolved);
  const reasons = new Map<string, string[]>();
  for (const conflict of data.conflicts) {
    const list = reasons.get(conflict.taskId) ?? [];
    list.push(t('schedule.conflictDetail', { task: conflict.title, predecessor: conflict.predecessorTitle }));
    reasons.set(conflict.taskId, list);
  }
  const blocked = new Set([...unresolved, ...reasons.keys()]);
  const needle = query.trim().toLowerCase();
  const matches = data.impacts.filter(i => (!onlyBlocked || blocked.has(i.taskId)) && i.title.toLowerCase().includes(needle));
  return <div className="min-w-0 space-y-2 text-sm" data-schedule-review="">
    <p className="font-medium">{t('schedule.preview', { count: data.moves.length })}</p>
    {blocked.size > 0 && <label className="flex items-center gap-2">
      <input type="checkbox" checked={onlyBlocked} onChange={e => setOnlyBlocked(e.target.checked)} />
      {t('schedule.blocked', { count: blocked.size })}
    </label>}
    {data.impacts.length > 10 && <input type="search" data-escape-clears="" className="w-full min-w-0 rounded border bg-transparent p-2" aria-label={t('schedule.search')} placeholder={t('schedule.search')}
      value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter') e.preventDefault();
        if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery(''); }
      }} />}
    <p role="status">{t('schedule.matches', { count: matches.length, total: data.impacts.length })}</p>
    <ul key={query + String(onlyBlocked)} tabIndex={0} aria-label={t('schedule.search')} className="max-h-56 divide-y overflow-auto break-words">
      {matches.map(i => <li key={i.taskId} className="py-1">
        <b>{i.title}</b> · {i.from ?? '–'} → {i.to ?? '–'}
        {i.startFrom !== i.startTo && <span> · {t('schedule.start', { before: i.startFrom ?? '–', after: i.startTo ?? '–' })}</span>}
        {i.from === i.to && i.startFrom === i.startTo && ' (' + t('schedule.unchanged') + ')'}
        {i.bufferBefore !== null && i.bufferAfter !== null && <span> · {t('schedule.buffer', { before: i.bufferBefore, after: i.bufferAfter })}</span>}
        {unresolved.has(i.taskId) && <p className="font-medium">{t(i.fixed ? 'schedule.fixed' : 'schedule.unresolved')}</p>}
        {reasons.get(i.taskId)?.map(reason => <p key={reason}>{reason}</p>)}
      </li>)}
    </ul>
  </div>;
}
