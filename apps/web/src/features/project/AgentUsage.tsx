import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AgentUsageRow } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { locale, t } from '../../i18n/index.js';
import { estimate, totals } from './agentCosts.js';

const field = 'min-h-10 w-full rounded-lg border bg-transparent px-2';
const n = (x: number) => x.toLocaleString(locale);

export function AgentUsage({ projectId }: { projectId: string }) {
  const [open, toggle] = useState(false);
  const [days, select] = useState(1);
  const report = useQuery({
    enabled: open,
    queryKey: ['agentUsage', projectId, days],
    queryFn: () => api.get<AgentUsageRow[]>('/api/projects/' + projectId + '/agents/usage?days=' + days),
    refetchInterval: open ? 15000 : false,
    retry: false,
  });
  return (
    <details onToggle={(e) => toggle(e.currentTarget.open)} className="min-w-0 rounded-2xl border p-4">
      <summary className="cursor-pointer font-semibold">{t('agents.costs')}</summary>
      {open && <UsageReport rows={report.isError ? undefined : report.data} error={report.isError} days={days} select={select} />}
    </details>
  );
}

type Rates = { input: string; output: string; currency: string };
const empty: Rates = { input: '', output: '', currency: 'EUR' };

export function UsageReport({ rows, error, days, select }: { rows?: AgentUsageRow[]; error?: boolean; days: number; select: (d: number) => void }) {
  const [prices, setPrices] = useState<Record<string, Rates>>({});
  const groups = new Map<string, AgentUsageRow[]>();
  for (const row of rows ?? []) {
    const key = row.target ?? row.channel;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const apiTotals = totals((rows ?? []).filter((r) => r.channel === 'api'));
  return (
    <div className="mt-3 grid min-w-0 gap-3">
      <select aria-label={t('agents.period')} className={field} value={days} onChange={(e) => select(Number(e.target.value))}>
        <option value="1">{t('agents.today')}</option>
        <option value="30">{t('agents.month')}</option>
      </select>
      {!rows ? (
        <p role="status">{t(error ? 'agents.error' : 'common.loading')}</p>
      ) : !rows.length ? (
        <p>{t('agents.noUsage')}</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ['agents.apiStarts', apiTotals.starts],
                ['agents.inTokens', apiTotals.input],
                ['agents.outTokens', apiTotals.output],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="min-w-0 break-words rounded-xl bg-violet-50 p-2 dark:bg-violet-950">
                <span className="text-xs">{t(label)}</span>
                <strong className="block break-all text-lg">{label === 'agents.apiStarts' || apiTotals.measured ? n(value) : '—'}</strong>
              </div>
            ))}
          </div>
          <p className="text-xs">{t('agents.autoApiCount', { count: n(apiTotals.automatic) })}</p>
          <p className="text-xs">{t('agents.coverage', { used: apiTotals.measured, total: apiTotals.starts })}</p>
          {[...groups].map(([key, group]) => (
            <UsageGroup key={key} rows={group} rates={prices[key] ?? empty} change={(rates) => setPrices((old) => ({ ...old, [key]: rates }))} />
          ))}
          <p className="text-xs opacity-80">{t('agents.costNote')}</p>
        </>
      )}
    </div>
  );
}

function UsageGroup({ rows, rates, change }: { rows: AgentUsageRow[]; rates: Rates; change: (value: Rates) => void }) {
  const first = rows[0]!;
  const apiGroup = first.channel === 'api';
  const sum = totals(rows);
  const { input, output, currency } = rates;
  function cost(row: typeof sum) {
    const amount = estimate(row, input, output);
    if (amount === null) return '—';
    const format = (x: number) => x.toLocaleString(locale, { style: 'currency', currency, maximumFractionDigits: 6 });
    return amount > 0 && amount < 0.000001 ? '< ' + format(0.000001) : format(amount);
  }
  return (
    <div className="grid min-w-0 gap-3 rounded-xl border p-3">
      <strong className="break-all">
        {apiGroup ? first.provider + ' · ' + first.model : first.channel === 'codex' ? 'Codex' : t('agents.externalRunner')}
      </strong>
      {apiGroup && sum.measured > 0 && (
        <>
          <fieldset className="grid min-w-0 grid-cols-2 gap-2 text-xs">
            <legend className="mb-1">{t('agents.rates')}</legend>
            <label>
              {t('agents.inTokens')}
              <input
                className={field}
                inputMode="decimal"
                maxLength={17}
                placeholder="—"
                value={input}
                onChange={(e) => change({ ...rates, input: e.target.value })}
              />
            </label>
            <label>
              {t('agents.outTokens')}
              <input
                className={field}
                inputMode="decimal"
                maxLength={17}
                placeholder="—"
                value={output}
                onChange={(e) => change({ ...rates, output: e.target.value })}
              />
            </label>
          </fieldset>
          {input && output && estimate(sum, input, output) === null && <p role="alert">{t('agents.invalidPrice')}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select
              aria-label={t('agents.currency')}
              className="rounded-lg border bg-transparent p-2"
              value={currency}
              onChange={(e) => {
                change({ ...empty, currency: e.target.value });
              }}
            >
              {['EUR', 'USD', 'CHF'].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <strong aria-live="polite">
              {t('agents.estimate')} · {cost(sum)}
            </strong>
          </div>
        </>
      )}
      {rows.map((r) => (
        <div key={r.agentId ?? 'probe'} className="grid gap-1 border-t pt-2">
          <div className="flex flex-wrap justify-between gap-1">
            <strong className="break-all">{r.agentId ? (r.name ?? t('agents.removed')) : t('agents.probes')}</strong>
            {apiGroup && <span>{cost(r)}</span>}
          </div>
          <span>{t('agents.counts', { starts: r.starts, automatic: r.automatic, revisions: r.revisions })}</span>
          {apiGroup && (
            <span className="text-xs">
              {r.measured ? t('agents.tokens', { input: n(r.input), output: n(r.output) }) + ' · ' : ''}
              {t('agents.coverage', { used: r.measured, total: r.starts })}
            </span>
          )}
        </div>
      ))}
      {!apiGroup && <p className="text-xs">{t('agents.unmetered')}</p>}
    </div>
  );
}
