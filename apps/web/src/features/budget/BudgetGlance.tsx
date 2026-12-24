import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { AreaDto, BudgetDto } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { useRights } from '../../platform/rights.js';
import { locale, t } from '../../i18n/index.js';
import { areaMatcher, type AreaFilter } from '../areas/areaActions.js';
import { ACCENT_FROM, ACCENT_SOFT, ACCENT_TO, DANGER, Meter, Num } from '../../ui/charts.js';

/**
 * ADR 0245: budget at a glance in the project state – spent (actual) of planned, in the selected area.
 * Same query key as the budget tool (shared cache); shown only with the tool and when the server lets the person read it.
 */
export function BudgetGlance({ projectId, tools, areas, area }: { projectId: string; tools: string[]; areas: AreaDto[]; area: AreaFilter }) {
  const rights = useRights();
  const allowed = tools.includes('budget') && rights.edit && !rights.guest;
  const q = useQuery({ queryKey: ['p', projectId, 'budget', 'overview'], queryFn: () => api.get<BudgetDto>(`/api/projects/${projectId}/budget`), enabled: allowed, retry: false });
  if (!allowed || !q.data) return null;
  const match = areaMatcher(areas, area);
  const lines = q.data.lines.filter((l) => match(l.areaId));
  const plan = lines.reduce((n, l) => n + l.sums.planCents, 0), actual = lines.reduce((n, l) => n + l.sums.actualCents, 0), open = lines.reduce((n, l) => n + l.sums.openCommittedCents, 0);
  if (!plan && !actual) return null;
  const cur = new Intl.NumberFormat(locale, { style: 'currency', currency: q.data.currency || 'EUR', maximumFractionDigits: 0 });
  const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const over = plan > 0 && actual + open > plan;
  return (
    <section aria-label={t('glance.budget')} data-budget-glance="">
      <h3 className="mb-1 text-xs font-semibold text-zinc-500">{t('glance.budget')}</h3>
      <Link to="/p/$projectId/budget" params={{ projectId }} className="block rounded-lg py-1 hover:text-[var(--color-accent-text)]">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <Num value={Math.round(actual / 100)} format={(n) => whole.format(n)} className={`text-2xl font-semibold ${over ? 'text-red-700 dark:text-red-400' : ''}`} />
          <span className="text-sm text-zinc-500">{t('glance.budgetOf', { plan: cur.format(plan / 100) })}</span>
        </span>
        <Meter className="mt-2" height="h-2.5" max={Math.max(plan, actual + open)} parts={[{ key: 'actual', value: actual, color: over ? `linear-gradient(90deg, ${DANGER}, #f87171)` : `linear-gradient(90deg, ${ACCENT_FROM}, ${ACCENT_TO})`, label: t('budget.actual') }, { key: 'open', value: open, color: over ? '#fecaca' : ACCENT_SOFT, label: t('budget.open') }]} />
        <span className="mt-1 block text-xs text-zinc-500">
          {plan > 0 ? t('glance.budgetShare', { pct: Math.round((actual / plan) * 100) }) : ''}
          {open > 0 && ` · ${t('glance.budgetOpen', { v: cur.format(open / 100) })}`}
        </span>
      </Link>
    </section>
  );
}
