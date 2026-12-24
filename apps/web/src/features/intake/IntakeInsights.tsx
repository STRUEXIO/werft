import { useQuery } from '@tanstack/react-query';
import type { IntakePageDto, IntakeState } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { InsightStrip, Insight } from '../../ui/Insights.js';
import { ACCENT_FROM, ACCENT_TO, Columns, Meter, Sparkline } from '../../ui/charts.js';

const ageDays = (iso: string, now: number) => Math.floor((now - Date.parse(iso)) / 864e5);
const STATE_COLOR: Partial<Record<IntakeState, string>> = { new: ACCENT_FROM, clarify: '#f59e0b', assigned: ACCENT_TO, closed: '#a1a1aa' };

/**
 * ADR 0246: intake at a glance – states as one bar (server counts), age of open items (0–2 / 3–7 / older, older in red)
 * and items received per week. The weekly line only appears when the first page reaches back eight weeks (no guessing).
 */
export function IntakeInsights({ pid, match, onState }: { pid: string; match: (areaId: string | null) => boolean; onState: (s: IntakeState) => void }) {
  const q = useQuery({ queryKey: ['p', pid, 'intake', 'list', 'all'], queryFn: () => api.get<IntakePageDto>(`/api/projects/${pid}/intake`) });
  const d = q.data;
  if (!d) return null;
  const c = d.counts;
  const total = c.new + c.clarify + c.assigned + c.closed;
  if (!total) return null;
  const now = Date.now();
  const items = d.items.filter((x) => match(x.areaId));
  const open = items.filter((x) => x.state === 'new' || x.state === 'clarify' || x.state === 'assigned');
  const ages = [open.filter((x) => ageDays(x.receivedAt, now) <= 2).length, open.filter((x) => { const a = ageDays(x.receivedAt, now); return a > 2 && a <= 7; }).length, open.filter((x) => ageDays(x.receivedAt, now) > 7).length];
  const oldest = items.length ? Math.max(...items.map((x) => ageDays(x.receivedAt, now))) : 0;
  const weekly = !d.next || oldest >= 56 ? Array.from({ length: 8 }, (_, i) => items.filter((x) => Math.floor(ageDays(x.receivedAt, now) / 7) === 7 - i).length) : null;
  const states = (['new', 'clarify', 'assigned', 'closed'] as const).filter((s) => c[s] > 0);
  return (
    <InsightStrip tool="intake">
      <Insight label={t('insights.intake.states', { n: total })} className="min-w-56 flex-1" data="states">
        <Meter height="h-3" label={states.map((s) => `${t(`intake.state.${s}` as MessageKey)}: ${c[s]}`).join(', ')} parts={states.map((s) => ({ key: s, value: c[s], color: STATE_COLOR[s]!, label: `${t(`intake.state.${s}` as MessageKey)}: ${c[s]}` }))} onPart={(k) => onState(k as IntakeState)} />
        <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
          {states.map((s) => (
            <span key={s} className="flex items-center gap-1">
              <span className="size-2 rounded-full" style={{ background: STATE_COLOR[s] }} />
              {t(`intake.state.${s}` as MessageKey)}: {c[s]}
            </span>
          ))}
        </span>
      </Insight>
      {open.length > 0 && (
        <Insight label={t('insights.intake.age')} className="w-44" data="age">
          <Columns
            height={40}
            label={t('insights.intake.ageAlt', { a: ages[0]!, b: ages[1]!, c: ages[2]! })}
            columns={[
              { key: 'a', label: t('insights.intake.age0'), title: `${t('insights.intake.age0')}: ${ages[0]}`, parts: [{ value: ages[0]!, color: ACCENT_TO }] },
              { key: 'b', label: t('insights.intake.age1'), title: `${t('insights.intake.age1')}: ${ages[1]}`, parts: [{ value: ages[1]!, color: ACCENT_FROM }] },
              { key: 'c', label: t('insights.intake.age2'), title: `${t('insights.intake.age2')}: ${ages[2]}`, parts: [{ value: ages[2]!, color: '#dc2626' }] },
            ]}
          />
        </Insight>
      )}
      {weekly && (
        <Insight label={t('insights.intake.weekly')} data="weekly">
          <span className="flex items-center gap-2">
            <Sparkline values={weekly} />
            <span className="text-sm tabular-nums text-zinc-600 dark:text-zinc-400">{weekly.reduce((a, b) => a + b, 0)}</span>
          </span>
        </Insight>
      )}
    </InsightStrip>
  );
}
