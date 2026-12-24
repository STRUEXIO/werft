import { useQuery } from '@tanstack/react-query';
import type { RegisterDto, RegisterFilter } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { InsightStrip, Insight } from '../../ui/Insights.js';
import { ACCENT_FROM, Meter, Num, Sparkline } from '../../ui/charts.js';

const weeksAgo = (iso: string, today: string) => Math.floor((Date.parse(`${today}T12:00:00Z`) - Date.parse(iso)) / (7 * 864e5));

/**
 * ADR 0246: approvals and decisions at a glance – the way from open to decided (approved / changes / withdrawn /
 * decided), overdue open requests and decisions per week (8 weeks). Same queries and visibility as the register filters.
 */
export function ApprovalInsights({ pid, area, today, counts, onFilter }: { pid: string; area: string; today: string; counts: Record<RegisterFilter, number>; onFilter: (f: RegisterFilter) => void }) {
  const open = useQuery({ queryKey: ['p', pid, 'register', 'open', area], queryFn: () => api.get<RegisterDto>(`/api/projects/${pid}/register?filter=open${area}`) });
  const decided = useQuery({ queryKey: ['p', pid, 'register', 'decided', area], queryFn: () => api.get<RegisterDto>(`/api/projects/${pid}/register?filter=decided${area}`) });
  if (!open.data || !decided.data) return null;
  const o = open.data.items, d = decided.data.items;
  if (!o.length && !d.length) return null;
  const n = (s: string) => d.filter((x) => x.state === s).length;
  const overdue = o.filter((x) => x.dueDate && x.dueDate < today).length;
  const parts = [
    { key: 'open', value: o.length, color: '#d4d4d8', label: `${t('insights.appr.open')}: ${o.length}` },
    { key: 'approved', value: n('approved'), color: '#10b981', label: `${t('insights.appr.approved')}: ${n('approved')}` },
    { key: 'decided', value: n('decided'), color: ACCENT_FROM, label: `${t('insights.appr.decided')}: ${n('decided')}` },
    { key: 'changes', value: n('changes'), color: '#f59e0b', label: `${t('insights.appr.changes')}: ${n('changes')}` },
    { key: 'withdrawn', value: n('withdrawn'), color: '#a1a1aa', label: `${t('insights.appr.withdrawn')}: ${n('withdrawn')}` },
  ].filter((p) => p.value > 0);
  const perWeek = Array.from({ length: 8 }, (_, i) => d.filter((x) => weeksAgo(x.at, today) === 7 - i).length);
  return (
    <InsightStrip tool="approvals">
      <Insight label={t('insights.appr.flow', { n: o.length + d.length })} className="min-w-64 flex-1" data="flow">
        <Meter parts={parts} height="h-3" label={parts.map((p) => p.label).join(', ')} onPart={(k) => onFilter(k === 'open' ? 'open' : 'decided')} />
        <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
          {parts.map((p) => (
            <span key={p.key} className="flex items-center gap-1">
              <span className="size-2 rounded-full" style={{ background: p.color }} />
              {p.label}
            </span>
          ))}
        </span>
      </Insight>
      <Insight label={t('insights.appr.mine')} onClick={() => onFilter('mine')} data="mine">
        <Num value={counts.mine} className="text-lg font-semibold" />
      </Insight>
      <Insight label={t('insights.appr.overdue')} onClick={() => onFilter('open')} data="overdue">
        <Num value={overdue} className={`text-lg font-semibold ${overdue ? 'text-red-700 dark:text-red-400' : ''}`} />
      </Insight>
      <Insight label={t('insights.appr.perWeek')} data="weeks">
        <span className="flex items-center gap-2">
          <Sparkline values={perWeek} />
          <span className="text-sm tabular-nums text-zinc-600 dark:text-zinc-400">{perWeek.reduce((a, b) => a + b, 0)}</span>
        </span>
      </Insight>
    </InsightStrip>
  );
}
