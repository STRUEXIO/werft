import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { addDays, todayIn, weekday } from '@werft/domain';
import type { TimeOverviewDto, TimeSummaryRow } from '@werft/contracts';
import { locale, t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { InsightStrip, Insight } from '../../ui/Insights.js';
import { ACCENT_FROM, ACCENT_SOFT, ACCENT_TO, Columns, Meter, Sparkline } from '../../ui/charts.js';
import { timeKey } from './timeShared.js';

const ZONE = 'Europe/Berlin';
/** Distinguishable shares for the distribution bar; the rest goes into “other” (grey). */
export const SHARE_COLORS = [ACCENT_FROM, ACCENT_TO, '#0d9488', '#6366f1', '#d97706'];
const hours = (min: number) => (min / 60).toLocaleString(locale, { maximumFractionDigits: 1 });

/** Monday of the week containing `day` */
export const mondayOf = (day: string) => addDays(day, -((weekday(day) + 6) % 7));

/**
 * ADR 0246: time at a glance – this week Mon–Sun (submitted vs. draft), weekly totals of the last eight weeks and the
 * month's distribution (per person for the lead, else per activity). Same visibility as the time tool itself.
 */
export function TimeInsights({ pid, month, monthLabel }: { pid: string; month: TimeOverviewDto; monthLabel: string }) {
  const today = todayIn(ZONE);
  const monday = mondayOf(today);
  const from = addDays(monday, -49);
  const q = useQuery({ queryKey: timeKey(pid, 'insights', from), queryFn: () => api.get<TimeOverviewDto>(`/api/projects/${pid}/time?from=${from}&to=${addDays(monday, 6)}`), staleTime: 30_000 });
  const weeks = useMemo(() => {
    const sums = Array.from({ length: 8 }, () => 0);
    const days = Array.from({ length: 7 }, () => ({ draft: 0, done: 0 }));
    for (const e of q.data?.entries ?? []) {
      const w = Math.floor((Date.parse(`${mondayOf(e.day)}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / (7 * 864e5));
      if (w >= 0 && w < 8) sums[w]! += e.minutes;
      if (e.day >= monday) {
        const i = (weekday(e.day) + 6) % 7;
        if (e.state === 'draft') days[i]!.draft += e.minutes;
        else days[i]!.done += e.minutes;
      }
    }
    return { sums, days };
  }, [q.data, from, monday]);
  if (!q.data) return null;
  const week = weeks.days.reduce((n, d) => n + d.draft + d.done, 0);
  const avg = Math.round(weeks.sums.slice(0, 7).reduce((n, x) => n + x, 0) / 7);
  const rows: TimeSummaryRow[] = month.lead ? month.byPerson : month.byActivity;
  const total = rows.reduce((n, r) => n + r.draftMinutes + r.submittedMinutes, 0);
  const sorted = [...rows].sort((a, b) => b.draftMinutes + b.submittedMinutes - (a.draftMinutes + a.submittedMinutes));
  const top = sorted.slice(0, SHARE_COLORS.length);
  const rest = sorted.slice(SHARE_COLORS.length).reduce((n, r) => n + r.draftMinutes + r.submittedMinutes, 0);
  const parts = [...top.map((r, i) => ({ key: r.key, value: r.draftMinutes + r.submittedMinutes, color: SHARE_COLORS[i]!, label: `${r.label}: ${hours(r.draftMinutes + r.submittedMinutes)} h` })), ...(rest ? [{ key: 'rest', value: rest, color: '#a1a1aa', label: `${t('insights.other')}: ${hours(rest)} h` }] : [])];
  const dayName = (i: number) => new Date(`${addDays(monday, i)}T12:00:00`).toLocaleDateString(locale, { weekday: 'narrow' });
  return (
    <InsightStrip tool="time">
      <Insight label={t('insights.time.week')} className="w-56" data="week">
        <span className="mb-2 block text-lg font-semibold tabular-nums">{t('insights.hours', { h: hours(week) })}</span>
        <Columns
          height={44}
          label={t('insights.time.weekAlt', { h: hours(week) })}
          columns={weeks.days.map((d, i) => ({
            key: String(i),
            label: dayName(i),
            muted: addDays(monday, i) > today,
            title: `${dayName(i)}: ${hours(d.done + d.draft)} h`,
            parts: [
              { value: d.done, color: ACCENT_FROM },
              { value: d.draft, color: ACCENT_SOFT },
            ],
          }))}
        />
      </Insight>
      <Insight label={t('insights.time.weeks')} data="weeks">
        <span className="flex items-center gap-3">
          <Sparkline values={weeks.sums} width={120} height={40} />
          <span className="text-sm text-zinc-600 dark:text-zinc-400">{t('insights.time.avg', { h: hours(avg) })}</span>
        </span>
      </Insight>
      {total > 0 && (
        <Insight label={t(month.lead ? 'insights.time.byPerson' : 'insights.time.byActivity', { month: monthLabel })} className="min-w-56 flex-1" data="share">
          <Meter parts={parts} height="h-3" label={parts.map((p) => p.label).join(', ')} />
          <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
            {parts.map((p) => (
              <span key={p.key} className="flex items-center gap-1">
                <span className="size-2 rounded-full" style={{ background: p.color }} />
                {p.label}
              </span>
            ))}
          </span>
        </Insight>
      )}
    </InsightStrip>
  );
}
