import '../../i18n/deLazy.js';
import { useQuery } from '@tanstack/react-query';
import type { ProjectStatisticsDto, ViewFilters } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { t, today } from '../../i18n/index.js';
import { InsightStrip, Insight } from '../../ui/Insights.js';
import { Num, Ring, Sparkline } from '../../ui/chartBase.js';

/**
 * ADR 0246: one line above the task lists – progress, open, overdue, due this week, completions of the last 14 days.
 * Same query (and cache) as the overview statistics; follows rights and the selected area. Figures open the table filtered.
 */
export default function TaskInsights({ projectId, area, onFilter }: { projectId: string; area: string; onFilter: (f: ViewFilters) => void }) {
  const day = today();
  const q = useQuery({ queryKey: ['p', projectId, 'statistics', day, area], queryFn: () => api.get<ProjectStatisticsDto>(`/api/projects/${projectId}/statistics?today=${day}&area=${area}`), staleTime: 30_000 });
  const d = q.data;
  if (d && !d.total) return null;
  // Keep the same geometry while figures arrive so rows do not move away from the pointer.
  const pct = d ? Math.round((d.done / d.total) * 100) : 0;
  const last14 = d?.trend.slice(-14).map((x) => x.completed) ?? [];
  const done14 = last14.reduce((n, x) => n + x, 0);
  return (
    <InsightStrip tool="tasks" className="mb-4">
      <div className="flex items-center gap-3" data-insight="progress" aria-busy={!d}>
        <Ring value={d?.done ?? 0} max={d?.total ?? 1} size={48} stroke={6} label={d ? t('glance.progressAlt', { pct, done: d.done, n: d.total }) : t('common.loading')}>
          <span className="text-xs font-semibold tabular-nums">{d ? `${pct}%` : '—'}</span>
        </Ring>
        <span>
          <span className="block text-xs text-zinc-500">{t('insights.tasks.done')}</span>
          <span className="text-lg font-semibold tabular-nums">
            {d ? <Num value={d.done} /> : '—'}
            <span className="text-sm font-normal text-zinc-500"> / {d?.total ?? '—'}</span>
          </span>
        </span>
      </div>
      <Insight label={t('stats.open')} onClick={() => onFilter({ done: false })} data="open">
        <span className="text-lg font-semibold">{d ? <Num value={d.open} /> : '—'}</span>
      </Insight>
      <Insight label={t('stats.overdue')} onClick={() => onFilter({ done: false, due: 'overdue' })} data="overdue">
        <span className={`text-lg font-semibold ${d?.overdue ? 'text-red-700 dark:text-red-400' : ''}`}>{d ? <Num value={d.overdue} /> : '—'}</span>
      </Insight>
      <Insight label={t('insights.tasks.week')} onClick={() => onFilter({ done: false, due: 'week' })} data="week">
        <span className="text-lg font-semibold">{d ? <Num value={d.dueWeek} /> : '—'}</span>
      </Insight>
      <Insight label={t('insights.tasks.trend')} className="ml-auto" data="trend">
        <span className="flex items-center gap-2" title={d ? t('insights.tasks.trendTitle', { n: done14 }) : t('common.loading')}>
          <Sparkline values={last14} />
          <span className="text-sm tabular-nums text-zinc-600 dark:text-zinc-400">{d ? done14 : '—'}</span>
        </span>
      </Insight>
    </InsightStrip>
  );
}

