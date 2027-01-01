import { HIGH_RISK_SCORE } from '@werft/domain';
import type { GoalDto, RiskDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { InsightStrip, Insight } from '../../ui/Insights.js';
import { ACCENT_FROM, Meter, Num, Ring } from '../../ui/charts.js';

export type RiskCell = { p: number; s: number };
const level = (n: number) => t(`goals.level.${n}` as MessageKey);
/** Matrix colour by score p×s (1…9): calm → amber → red */
const tone = (score: number) => (score >= HIGH_RISK_SCORE ? '#ef4444' : score >= 3 ? '#f59e0b' : '#a3e635');

/** Share of the way from baseline to target – measured values only (ADR 0084) */
export function goalShare(g: GoalDto): number | null {
  const cur = g.current?.value ?? null;
  return g.target !== null && cur !== null && g.baseline !== null && g.target !== g.baseline ? Math.max(0, Math.min(1, (cur - g.baseline) / (g.target - g.baseline))) : null;
}

/**
 * ADR 0246: goals and risks at a glance – goal states as one bar, average progress of open measured goals, and a 3×3
 * risk matrix (probability × impact) of the risks that are not closed. A matrix cell filters the risk list.
 */
export function GoalInsights({ goals, risks, cell, onCell }: { goals: GoalDto[]; risks: RiskDto[]; cell: RiskCell | null; onCell: (c: RiskCell | null) => void }) {
  const live = risks.filter((r) => r.state !== 'closed');
  if (!goals.length && !live.length) return null;
  const count = (s: GoalDto['state']) => goals.filter((g) => g.state === s).length;
  const measured = goals.filter((g) => g.state === 'open').map(goalShare).filter((x): x is number => x !== null);
  const avg = measured.length ? Math.round((measured.reduce((n, x) => n + x, 0) / measured.length) * 100) : null;
  const parts = [
    { key: 'achieved', value: count('achieved'), color: '#10b981', label: `${t('goals.gstate.achieved')}: ${count('achieved')}` },
    { key: 'open', value: count('open'), color: ACCENT_FROM, label: `${t('goals.gstate.open')}: ${count('open')}` },
    { key: 'missed', value: count('missed'), color: '#ef4444', label: `${t('goals.gstate.missed')}: ${count('missed')}` },
    { key: 'dropped', value: count('dropped'), color: '#a1a1aa', label: `${t('goals.gstate.dropped')}: ${count('dropped')}` },
  ].filter((p) => p.value > 0);
  return (
    <InsightStrip tool="goals">
      {goals.length > 0 && (
        <Insight label={t('insights.goals.states', { n: goals.length })} className="w-64" data="goals">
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
      {avg !== null && (
        <Insight label={t('insights.goals.avg')} data="avg">
          <span className="flex items-center gap-3">
            <Ring value={avg} max={100} size={52} stroke={6} label={t('insights.goals.avgAlt', { pct: avg, n: measured.length })}>
              <span className="text-xs font-semibold tabular-nums">
                <Num value={avg} />%
              </span>
            </Ring>
            <span className="whitespace-pre-line text-xs text-zinc-500">{t('insights.goals.avgOf', { n: measured.length })}</span>
          </span>
        </Insight>
      )}
      {live.length > 0 && (
        <Insight label={t('insights.goals.matrix', { n: live.length })} data="matrix">
          <div className="flex items-stretch gap-2">
            <span className="flex w-4 items-center justify-center">
              <span className="-rotate-90 text-[10px] whitespace-nowrap text-zinc-500">{t('insights.goals.probability')}</span>
            </span>
            <div>
              <div className="grid grid-cols-3 gap-1" role="group" aria-label={t('insights.goals.matrixAlt')}>
                {[3, 2, 1].flatMap((p) =>
                  [1, 2, 3].map((s) => {
                    const n = live.filter((r) => r.probability === p && r.severity === s).length;
                    const active = cell?.p === p && cell.s === s;
                    return (
                      <button
                        key={`${p}${s}`}
                        type="button"
                        disabled={!n}
                        aria-pressed={active}
                        onClick={() => onCell(active ? null : { p, s })}
                        title={t('insights.goals.cell', { p: level(p), s: level(s), n })}
                        aria-label={t('insights.goals.cell', { p: level(p), s: level(s), n })}
                        className={`chart-seg grid size-9 place-items-center rounded-md text-xs font-semibold tabular-nums ${active ? 'ring-2 ring-zinc-900 dark:ring-white' : ''} ${n ? 'text-zinc-900 hover:opacity-80' : 'text-transparent'}`}
                        style={{ background: n ? tone(p * s) : `color-mix(in srgb, ${tone(p * s)} 18%, transparent)` }}
                        data-risk-cell={`${p}:${s}`}
                      >
                        {n || ''}
                      </button>
                    );
                  }),
                )}
              </div>
              <span className="mt-1 block text-center text-[10px] text-zinc-500">{t('insights.goals.severity')}</span>
            </div>
          </div>
        </Insight>
      )}
    </InsightStrip>
  );
}
