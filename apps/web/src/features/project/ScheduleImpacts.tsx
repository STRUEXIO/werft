import { useState } from 'react';
import { t } from '../../i18n/index.js';

type Pressure = { taskId: string; day: string; name: string; count: number; entries?: { day: string; name: string }[] };

function PressureNotice({ warning }: { warning: Pressure }) {
  const summary = t('schedule.pressure', { day: warning.day, name: warning.name, count: warning.count });
  if (!warning.entries) return <p className="font-medium">{summary}</p>;
  return <details>
    <summary className="cursor-pointer py-2 font-medium">{summary}</summary>
    <ul className="pl-3">
      {warning.entries.map(({ day, name }, index) => <li key={index}>{day} · {name}</li>)}
    </ul>
  </details>;
}

export type SchedulePreview = { pressure?: { limited: boolean; items: Pressure[] }; signature: string; moves: { taskId: string }[]; impacts: { taskId: string; title: string; fixed: boolean; from: string | null; to: string | null; startFrom: string | null; startTo: string | null; bufferBefore: number | null; bufferAfter: number | null }[]; conflicts: { taskId: string; predecessorId: string; title: string; predecessorTitle: string }[]; unresolved: string[] };

export function ScheduleImpacts({ data, busy, workdays, changeSpacing }: { data: SchedulePreview; busy: boolean; workdays?: boolean; changeSpacing: (value: boolean) => Promise<void> }) {
  const [query, setQuery] = useState('');
  const [onlyBlocked, setOnlyBlocked] = useState(false);
  const unresolved = new Set(data.unresolved);
  const reasons = new Map<string, string[]>();
  for (const conflict of data.conflicts) {
    const list = reasons.get(conflict.taskId) ?? [];
    list.push(t('schedule.conflictDetail', { task: conflict.title, predecessor: conflict.predecessorTitle }));
    reasons.set(conflict.taskId, list);
  }
  const warnings = new Map(data.pressure?.items.map(w => [w.taskId, w]));
  const blocked = new Set([...unresolved, ...reasons.keys()]);
  const needle = query.trim().toLowerCase();
  const matches = data.impacts.filter(i => (!onlyBlocked || blocked.has(i.taskId)) && i.title.toLowerCase().includes(needle));
  return <div className="min-w-0 space-y-2 text-sm" data-schedule-review="">
    {data.impacts.length > 1 && <label className="flex items-start gap-2 py-2">
      <input type="checkbox" className="mt-1" checked={!!workdays} disabled={busy}
        onChange={event => void changeSpacing(event.target.checked)} />
      <span>{t("schedule.workdaySpacing")}</span>
    </label>}
    <p className="font-medium">{t('schedule.preview', { count: data.moves.length })}</p>
    {blocked.size > 0 && <label className="flex items-center gap-2">
      <input type="checkbox" checked={onlyBlocked} onChange={e => setOnlyBlocked(e.target.checked)} />
      {t('schedule.blocked', { count: blocked.size })}
    </label>}
    {data.pressure?.limited && <p>{t('schedule.pressureLimit')}</p>}
    {warnings.size > 0 && <p role="status">{t('schedule.pressureInfo', { count: warnings.size })}</p>}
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
        <span> · {t(i.from === i.to && i.startFrom === i.startTo ? 'schedule.unchanged'
          : i.taskId === data.impacts[0]?.taskId ? 'schedule.directChange' : 'schedule.afterChange')}</span>
        {i.bufferBefore !== null && i.bufferAfter !== null && <span> · {t(workdays ? 'schedule.workBuffer' : 'schedule.buffer', { before: i.bufferBefore, after: i.bufferAfter })}</span>}
        {warnings.has(i.taskId) && <PressureNotice warning={warnings.get(i.taskId)!} />}
        {unresolved.has(i.taskId) && <p className="font-medium">{t(i.fixed ? 'schedule.fixed' : 'schedule.unresolved')}</p>}
        {reasons.get(i.taskId)?.map(reason => <p key={reason}>{reason}</p>)}
      </li>)}
    </ul>
  </div>;
}
