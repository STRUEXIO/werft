import { addDays } from '@werft/domain';
import type { BudgetLineDto } from '@werft/contracts';
import { locale, t } from '../../i18n/index.js';
import { InsightStrip, Insight } from '../../ui/Insights.js';
import { BurnUp, type BurnPoint } from '../../ui/charts.js';

const days = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);

/**
 * ADR 0246: actual spending over time against the plan (grey line). Cumulative expenses of the shown positions, from
 * the first expense until today; more than ~4 months are summed per week.
 */
export function BudgetInsights({ lines, today, money }: { lines: BudgetLineDto[]; today: string; money: (c: number) => string }) {
  const expenses = lines.flatMap((l) => l.expenses).filter((e) => e.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  const plan = lines.reduce((n, l) => n + l.sums.planCents, 0);
  if (!expenses.length || !plan) return null;
  const start = addDays(expenses[0]!.date, -1);
  const span = Math.max(1, days(start, today));
  const step = span > 120 ? 7 : 1;
  const points: BurnPoint[] = [];
  let i = 0, sum = 0;
  for (let d = start; ; d = addDays(d, step)) {
    const end = d > today ? today : d;
    while (i < expenses.length && expenses[i]!.date <= end) sum += expenses[i++]!.amountCents;
    points.push({ day: end, scope: plan, done: sum });
    if (end >= today) break;
  }
  const actual = sum, share = Math.round((actual / plan) * 100);
  const perMonth = Math.round(actual / Math.max(1, span / 30.4));
  const left = plan - actual;
  const short = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: '2-digit', month: '2-digit' });
  return (
    <InsightStrip tool="budget">
      <Insight label={t('insights.budget.curve')} className="min-w-64 flex-1" data="curve">
        <BurnUp points={points} height={96} label={t('insights.budget.curveAlt', { actual: money(actual), plan: money(plan), pct: share })} />
        <span className="mt-1 flex justify-between text-xs text-zinc-500">
          <span>{short(start)}</span>
          <span className="flex items-center gap-3">
            <span className="flex items-center gap-1"><span className="h-0.5 w-3 rounded bg-zinc-400" />{t('budget.plan')}</span>
            <span className="flex items-center gap-1"><span className="h-1 w-3 rounded bg-[var(--color-accent)]" />{t('budget.actual')}</span>
          </span>
          <span>{t('insights.today')}</span>
        </span>
      </Insight>
      <Insight label={t('insights.budget.pace')} data="pace">
        <span className="block text-lg font-semibold tabular-nums">{money(perMonth)}</span>
        <span className="block text-xs text-zinc-500">{t('insights.budget.perMonth')}</span>
        <span className={`mt-2 block text-sm ${left < 0 ? 'font-semibold text-red-700 dark:text-red-400' : 'text-zinc-600 dark:text-zinc-400'}`}>
          {left < 0 ? t('budget.meterOver', { v: money(-left) }) : perMonth > 0 ? t('insights.budget.lasts', { n: Math.max(0, Math.floor(left / perMonth)) }) : ''}
        </span>
      </Insight>
    </InsightStrip>
  );
}
