import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { t } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';

type Plan = { finish: string; items: { id: string; title: string; days: number; end: string; float: number; reserve: number | null; predecessors: string[] }[] };

export function CriticalPath({ projectId, allowed }: { projectId: string; allowed: boolean }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={e => setOpen(e.currentTarget.open)} className="min-w-0 text-sm" data-critical-path="">
    <summary className="cursor-pointer font-medium">{t('schedule.path')}</summary>
    {open && (allowed ? <PathResult projectId={projectId} /> : <p>{t('schedule.partial')}</p>)}
  </details>;
}

function PathResult({ projectId }: { projectId: string }) {
  const [workdays, setWorkdays] = useState(false);
  return <div className="space-y-2 py-2">
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={workdays} onChange={event => setWorkdays(event.target.checked)} />
      {t('schedule.pathWorkdays')}
    </label>
    <PathEstimate projectId={projectId} workdays={workdays} />
  </div>;
}

function PathEstimate({ projectId, workdays }: { projectId: string; workdays: boolean }) {
  const q = useQuery({ queryKey: ['p', projectId, 'critical-path', workdays], retry: false, refetchOnMount: 'always',
    queryFn: () => api.get<{ plan: Plan | null }>(`/api/projects/${projectId}/schedule/critical${workdays ? '?workdays=true' : ''}`) });
  if (q.isError) return <p>{t(q.error instanceof ApiError && q.error.status === 403 ? 'schedule.partial' : 'error.generic')}</p>;
  if (q.isFetching || q.isPaused) return <p>{t('schedule.checking')}</p>;
  const plan = q.data?.plan;
  if (!plan) return <p>{t('schedule.incomplete')}</p>;
  const titles = new Map(plan.items.map(i => [i.id, i.title]));
  return <div className="space-y-2 py-2">
    <strong>{t('schedule.finish', { date: plan.finish })}</strong>
    <p>{t(workdays ? 'schedule.workAssumptions' : 'schedule.assumptions')}</p>
    <ol className="max-h-72 divide-y overflow-auto break-words" tabIndex={0}>
      {plan.items.map(i => <li key={i.id} className="py-1" data-critical={i.float === 0}>
        <b>{i.title}</b> {i.float === 0 && <strong>· {t('schedule.critical')}</strong>}
        {i.predecessors.length > 0 && <div>{t('schedule.after', { names: i.predecessors.map(id => titles.get(id)).join(', ') })}</div>}
        <div>{t(workdays ? 'schedule.workFloat' : 'schedule.float', { days: i.days, date: i.end, count: i.float })}
          {i.reserve !== null && <span className={i.reserve < 0 ? 'font-bold' : ''}> · {t(workdays ? 'schedule.workReserve' : 'schedule.reserve', { count: i.reserve })}</span>}
        </div>
      </li>)}
    </ol>
  </div>;
}
