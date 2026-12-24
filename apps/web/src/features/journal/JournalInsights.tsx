import { useEffect } from 'react';
import { addDays, todayIn, weekday } from '@werft/domain';
import type { JournalKind } from '@werft/contracts';
import { formatDue, t, type MessageKey } from '../../i18n/index.js';
import { InsightStrip, Insight } from '../../ui/Insights.js';
import { HeatGrid, Num } from '../../ui/charts.js';
import { useJournal } from './journalQueries.js';

const WEEKS = 12;

/**
 * ADR 0246: journal activity – one square per day over twelve weeks (colour = number of entries), total and most
 * frequent kinds. Own query (area only, not the list filters), loads at most a few pages.
 */
export function JournalInsights({ pid, area, onKind }: { pid: string; area: string; onKind: (k: JournalKind) => void }) {
  const today = todayIn(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const start = addDays(today, -((weekday(today) + 6) % 7) - (WEEKS - 1) * 7);
  const q = useJournal(pid, false, true, { area, from: start });
  const pages = q.data?.pages.length ?? 0;
  useEffect(() => {
    if (q.hasNextPage && !q.isFetchingNextPage && pages < 6) void q.fetchNextPage();
  }, [q.hasNextPage, q.isFetchingNextPage, pages]); // eslint-disable-line react-hooks/exhaustive-deps
  if (q.isPending) return null;
  const items = q.items.filter((x) => x.occurredOn >= start && x.occurredOn <= today);
  if (!items.length) return null;
  const byDay = new Map<string, number>();
  for (const x of items) byDay.set(x.occurredOn, (byDay.get(x.occurredOn) ?? 0) + 1);
  const cells = Array.from({ length: WEEKS * 7 }, (_, i) => {
    const day = addDays(start, i), n = byDay.get(day) ?? 0;
    return { day, n, future: day > today, title: t('insights.journal.day', { day: formatDue(day), n }) };
  });
  const kinds = [...items.reduce((m, x) => m.set(x.kind, (m.get(x.kind) ?? 0) + 1), new Map<JournalKind, number>())].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const activeDays = byDay.size;
  return (
    <InsightStrip tool="journal">
      <Insight label={t('insights.journal.grid', { n: WEEKS })} data="grid">
        <HeatGrid cells={cells} label={t('insights.journal.gridAlt', { n: items.length, days: activeDays, weeks: WEEKS })} />
      </Insight>
      <Insight label={t('insights.journal.total')} data="total">
        <Num value={items.length} className="block text-2xl font-semibold" />
        <span className="block text-xs text-zinc-500">{t('insights.journal.days', { n: activeDays })}</span>
      </Insight>
      <Insight label={t('insights.journal.kinds')} data="kinds">
        <span className="flex flex-col items-start gap-1">
          {kinds.map(([k, n]) => (
            <button key={k} type="button" onClick={() => onKind(k)} className="min-h-8 rounded-md px-1 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">
              {t(`journal.kind.${k}` as MessageKey)} <span className="tabular-nums text-zinc-500">{n}</span>
            </button>
          ))}
        </span>
      </Insight>
    </InsightStrip>
  );
}
