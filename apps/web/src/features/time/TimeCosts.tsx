import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import type { BudgetDto, ProjectSnapshotDto, TimeCostOpenDto, TimeCostPlanDto, TimeRateDto, TimeReportDto } from '@werft/contracts';
import { t, locale, parseDecimal } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Section } from '../../ui/Tool.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { formatMinutes } from './timeShared.js';

/**
 * ADR 0140: Stundensätze (nur Leitung, mit Gültigkeit) und bewusste Übernahme eines freigegebenen Nachweises als
 * Kosten in eine Budgetposition – mit Vorschau, nichts doppelt, Korrekturen als Differenz.
 */
const euro = (c: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(c / 100);
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
const ratesKey = (pid: string) => ['p', pid, 'time', 'rates'];

export function RatesSection({ pid, snapshot }: { pid: string; snapshot: ProjectSnapshotDto }) {
  const q = useQuery({ queryKey: ratesKey(pid), queryFn: () => api.get<{ items: TimeRateDto[] }>(`/api/projects/${pid}/time-rates`) });
  const people = snapshot.members.filter((m) => m.role !== 'guest' && !m.viaLink);
  const [f, setF] = useState({ userId: '', rate: '', from: '', to: '' });
  async function add(e: FormEvent) {
    e.preventDefault();
    const cents = Math.round((parseDecimal(f.rate) ?? 0) * 100);
    if (!cents || cents < 1) return toast(t('rates.invalid'), { kind: 'error' });
    try {
      await api.post(`/api/projects/${pid}/time-rates`, { opId: newOpId(), id: newUuid(), userId: f.userId || null, cents, validFrom: f.from, validTo: f.to || null });
      setF({ userId: '', rate: '', from: '', to: '' });
      void queryClient.invalidateQueries({ queryKey: ratesKey(pid) });
    } catch (x) {
      fail(x);
    }
  }
  async function remove(r: TimeRateDto) {
    try {
      await api.del(`/api/projects/${pid}/time-rates/${r.id}`, { opId: newOpId() });
      void queryClient.invalidateQueries({ queryKey: ratesKey(pid) });
    } catch (x) {
      fail(x);
    }
  }
  return (
    <Section title={t('rates.title')} hint={t('rates.hint')} data-time-rates="">
      {(q.data?.items ?? []).length > 0 && (
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
          {q.data!.items.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2" data-time-rate={r.userName ?? 'standard'}>
              <span className="min-w-0 flex-1">{r.userName ?? t('rates.default')}</span>
              <span className="tabular-nums">{t('rates.perHour', { v: euro(r.cents) })}</span>
              <span className="text-zinc-500">{r.validTo ? t('rates.range', { from: r.validFrom, to: r.validTo }) : t('rates.since', { from: r.validFrom })}</span>
              <Button variant="ghost" onClick={() => void remove(r)} aria-label={t('rates.remove')}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => void add(e)} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_10rem_10rem_auto]" data-time-rate-form="">
        <Field label={t('rates.person')}>
          <Select value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}>
            <option value="">{t('rates.default')}</option>
            {people.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('rates.rate')}>
          <Input required value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} inputMode="decimal" placeholder="60,00" data-rate-input="" />
        </Field>
        <Field label={t('rates.from')}>
          <Input type="date" required value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} data-rate-from="" />
        </Field>
        <Field label={t('rates.to')}>
          <Input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        </Field>
        <Button type="submit" variant="primary" className="col-span-2 sm:col-span-1" data-rate-add="">
          {t('rates.add')}
        </Button>
      </form>
    </Section>
  );
}

export function CostSheet({ pid, report, onClose }: { pid: string; report: TimeReportDto; onClose: () => void }) {
  const plan = useQuery({ queryKey: ['p', pid, 'time', 'costs', report.id], queryFn: () => api.get<TimeCostPlanDto>(`/api/projects/${pid}/time-reports/${report.id}/costs`), retry: false, staleTime: 0 });
  const budget = useQuery({ queryKey: ['p', pid, 'budget', 'overview'], queryFn: () => api.get<BudgetDto>(`/api/projects/${pid}/budget`) });
  const [lineId, setLineId] = useState('');
  const [busy, setBusy] = useState(false);
  const p = plan.data;
  async function run() {
    if (!p || !lineId) return;
    setBusy(true);
    try {
      await api.post(`/api/projects/${pid}/time-reports/${report.id}/costs`, { opId: newOpId(), lineId, expectedPlan: p.planKey });
      toast(t('costs.transferred', { v: euro(p.totalCents) }));
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'budget'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'time', 'costs'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'budget'] });
      onClose();
    } catch (x) {
      if (x instanceof ApiError && x.status === 409) {
        toast(t('costs.planChanged'), { kind: 'error' });
        void plan.refetch();
      } else fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet open onClose={onClose} title={t('costs.transferTitle', { n: report.number || plan.data?.reportNumber || '' })}>
      <div className="space-y-4" data-cost-sheet="">
        {plan.error && <Notice kind="error">{plan.error instanceof ApiError ? plan.error.message : t('error.generic')}</Notice>}
        {p && (
          <>
            {p.missingRates.length > 0 && <Notice kind="error">{t('costs.missingRates', { names: p.missingRates.join(', ') })}</Notice>}
            {p.rows.length === 0 && p.missingRates.length === 0 && p.moves.length === 0 && <Notice>{t(p.stale ? 'costs.allStale' : 'costs.nothing')}</Notice>}
            {p.stale > 0 && p.rows.length > 0 && <p className="text-xs text-zinc-500" data-cost-stale={p.stale}>{t('costs.stale', { n: p.stale })}</p>}
            {p.mismatchCents !== 0 && <Notice kind="error">{t('costs.mismatch', { v: euro(p.mismatchCents) })}</Notice>}
            {p.taskMismatch > 0 && <Notice>{t('costs.taskMismatch', { n: p.taskMismatch })}</Notice>}
            {/* R146-02: Umordnungen zwischen Aufgaben verständlich nennen */}
            {p.moves.length > 0 && (
              <ul className="space-y-0.5 text-sm" data-cost-moves={p.moves.length}>
                {p.moves.map((m, i) => (
                  <li key={i}>
                    {m.fromCents === m.toCents
                      ? t('costs.move', { v: euro(m.toCents), from: m.from ?? t('costs.noTask'), to: m.to ?? t('costs.noTask') })
                      : t('costs.moveChanged', { from: m.from ?? t('costs.noTask'), was: euro(m.fromCents), to: m.to ?? t('costs.noTask'), now: euro(m.toCents) })}
                  </li>
                ))}
              </ul>
            )}
            {p.rows.length > 0 && (
              <table className="w-full text-sm" data-cost-plan="">
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {p.rows.map((r, i) => (
                    <tr key={i} data-cost-row={r.kind}>
                      <td className="py-2">
                        {r.userName ?? '?'}
                        {r.reason !== 'new' && <span className="ml-2 text-xs text-amber-700 dark:text-amber-400">{t(`costs.reason.${r.reason}` as 'costs.reason.minutes')}</span>}
                      </td>
                      <td className="py-2 text-right tabular-nums">{formatMinutes(r.minutes)}</td>
                      <td className="py-2 text-right tabular-nums">{euro(r.cents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="text-sm" data-cost-total="">
              <span className="font-semibold">{t('costs.total', { v: euro(p.totalCents) })}</span>
              {p.skipped > 0 && <span className="block text-zinc-500">{t('costs.skipped', { n: p.skipped })}</span>}
            </p>
            <Field label={t('costs.line')}>
              <Select value={lineId} onChange={(e) => setLineId(e.target.value)} data-cost-line="">
                <option value="">{t('costs.chooseLine')}</option>
                {(budget.data?.lines ?? []).map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.category ? `${l.category} · ${l.title}` : l.title}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="text-xs text-zinc-500">{t('costs.transferHint')}</p>
            <Button variant="primary" busy={busy} disabled={!lineId || p.missingRates.length > 0 || p.rows.length === 0} onClick={() => void run()} data-cost-run="">
              {t('costs.transfer')}
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** 0.144: offene Kostenübernahmen je Nachweis (Betrag) – nur Leitung mit Budget */
export function useOpenCosts(pid: string, enabled: boolean): Map<string, number> {
  const q = useQuery({ queryKey: ['p', pid, 'time', 'costs', 'open'], queryFn: () => api.get<TimeCostOpenDto>(`/api/projects/${pid}/time-costs/open`), enabled, staleTime: 10_000 });
  return new Map((q.data?.items ?? []).map((i) => [i.reportId, i.totalCents]));
}

/** 0.144: „Nachweis freigegeben. 90 € als Kosten übernehmen?“ – nie still buchen, „Später“ lässt die Übernahme offen */
export function CostOffer({ pid, reportId, onOpen, onLater }: { pid: string; reportId: string; onOpen: (reportNumber: number) => void; onLater: () => void }) {
  const plan = useQuery({ queryKey: ['p', pid, 'time', 'costs', reportId], queryFn: () => api.get<TimeCostPlanDto>(`/api/projects/${pid}/time-reports/${reportId}/costs`), retry: false, staleTime: 0 });
  const p = plan.data;
  if (!p || (p.rows.length === 0 && p.missingRates.length === 0)) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/5 px-3 py-2 text-sm" role="status" data-cost-offer={p.totalCents}>
      <span className="min-w-0 flex-1">{p.missingRates.length ? t('costs.offerMissing', { n: p.reportNumber }) : t('costs.offer', { n: p.reportNumber, v: euro(p.totalCents) })}</span>
      <Button variant="primary" onClick={() => onOpen(p.reportNumber)} data-cost-offer-open="">
        {t('costs.transferOpen')}
      </Button>
      <Button variant="ghost" onClick={onLater} data-cost-offer-later="">
        {t('costs.later')}
      </Button>
    </div>
  );
}
