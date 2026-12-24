import '../../i18n/deLazy.js';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BarChart3, CalendarDays, Gauge, ChevronLeft, ChevronRight, Download, Send } from 'lucide-react';
import { TIME_REPORT_GROUPS, type MyTimeDto, type TimeEvaluationDto, type TimeReportGroup } from '@werft/contracts';
import { addDays, todayIn } from '@werft/domain';
import { locale, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient, useMe } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { EmptyState, Section, ViewSwitch } from '../../ui/Tool.js';
import { formatMinutes } from './timeShared.js';
import { QuotaList } from './TimeQuota.js';
import { CapacityView } from '../capacity/CapacityView.js';

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const weekday = (d: string) => (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7;
const monday = (d: string) => addDays(d, -weekday(d));
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'numeric' });
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
const monthEnd = (d: string) => addDays(monthStart(addDays(monthStart(d), 32)), -1);
const hours = (m: number) => (m / 60).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** F12 (ADR 0288): own week across all projects, and the evaluation across projects */
export default function TimesPage({ tab }: { tab?: 'woche' | 'auswertung' | 'auslastung' }) {
  const [view, setView] = useState<'woche' | 'auswertung' | 'auslastung'>(tab ?? 'woche');
  return (
    <div className="space-y-6" data-times-page={view}>
      <h1 className="text-2xl font-semibold">{t('times.title')}</h1>
      <ViewSwitch
        label={t('times.sections')}
        value={view}
        onChange={setView}
        items={[
          { id: 'woche' as const, label: t('times.week'), icon: <CalendarDays className="size-4" aria-hidden /> },
          { id: 'auswertung' as const, label: t('times.evaluation'), icon: <BarChart3 className="size-4" aria-hidden /> },
          { id: 'auslastung' as const, label: t('times.capacity'), icon: <Gauge className="size-4" aria-hidden /> },
        ]}
      />
      {view === 'woche' ? <MyWeek /> : view === 'auswertung' ? <Evaluation /> : <CapacityView />}
    </div>
  );
}

function MyWeek() {
  const [from, setFrom] = useState(() => monday(todayIn(ZONE)));
  const to = addDays(from, 6);
  const key = ['me', 'time', from];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<MyTimeDto>(`/api/me/time?from=${from}&to=${to}`) });
  const [busy, setBusy] = useState(false);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(from, i)), [from]);
  const d = q.data;
  const drafts = d?.entries.filter((e) => e.state === 'draft' && e.canEdit).length ?? 0;
  async function submit() {
    setBusy(true);
    try {
      const r = await api.post<{ count: number; projects: number }>('/api/me/time-submit', { opId: newOpId(), from, to });
      toast(t('times.submitted', { n: r.count, projects: r.projects }));
      void queryClient.invalidateQueries({ queryKey: ['me', 'time'] });
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section
      title={t('times.weekOf', { from: dayLabel(from), to: dayLabel(to) })}
      data-my-week=""
      actions={
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" onClick={() => setFrom(addDays(from, -7))} aria-label={t('times.prevWeek')}><ChevronLeft className="size-4" aria-hidden /></Button>
          <Button variant="ghost" onClick={() => setFrom(monday(todayIn(ZONE)))}>{t('times.thisWeek')}</Button>
          <Button variant="ghost" onClick={() => setFrom(addDays(from, 7))} aria-label={t('times.nextWeek')}><ChevronRight className="size-4" aria-hidden /></Button>
          {drafts > 0 && <Button variant="primary" busy={busy} onClick={() => void submit()} data-week-submit=""><Send className="size-4" aria-hidden />{t('times.submitWeek', { n: drafts })}</Button>}
        </div>
      }
    >
      {q.isError ? <LoadError onRetry={() => void q.refetch()} /> : !d ? <ViewSkeleton kind="table" /> : (
        <div className="space-y-4">
          <p className="text-sm text-zinc-500" aria-live="polite">{t('times.weekSum', { total: formatMinutes(d.draftMinutes + d.submittedMinutes), drafts: formatMinutes(d.draftMinutes) })}</p>
          {d.entries.length === 0 ? <EmptyState>{t('times.weekEmpty')}</EmptyState> : (
            <ul className="space-y-3">
              {days.filter((day) => d.days[day]).map((day) => (
                <li key={day} data-week-day={day}>
                  <h3 className="flex items-baseline justify-between border-b border-zinc-200 pb-1 text-sm font-medium dark:border-zinc-800"><span>{dayLabel(day)}</span><span>{formatMinutes(d.days[day] ?? 0)}</span></h3>
                  <ul className="mt-1 divide-y divide-zinc-100 dark:divide-zinc-800">
                    {d.entries.filter((e) => e.day === day).map((e) => (
                      <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm" data-week-entry={e.id}>
                        <Link to="/p/$projectId/zeit" params={{ projectId: e.projectId }} className="font-mono text-xs text-zinc-500 hover:underline">{e.projectKey}</Link>
                        <span className="min-w-0 flex-1 break-words">{e.taskTitle ?? e.activity ?? e.projectName}{e.taskTitle && e.activity ? <span className="text-zinc-500"> · {e.activity}</span> : null}</span>
                        <span className={`rounded-full px-2 text-xs ${e.state === 'draft' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100' : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200'}`}>{t(e.state === 'draft' ? 'times.state.draft' : 'times.state.submitted')}</span>
                        <span className="w-16 text-right tabular-nums">{formatMinutes(e.minutes)}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-zinc-500">{t('times.weekHint')}</p>
        </div>
      )}
    </Section>
  );
}

function Evaluation() {
  const me = useMe().data;
  const workspaces = (me?.workspaces ?? []).filter((w) => w.role && w.role !== 'guest');
  const [ws, setWs] = useState(workspaces[0]?.id ?? '');
  const today = todayIn(ZONE);
  const [from, setFrom] = useState(() => monthStart(today));
  const [to, setTo] = useState(() => monthEnd(today));
  const [group, setGroup] = useState<TimeReportGroup>('customer');
  const [customer, setCustomer] = useState('');
  const [cost, setCost] = useState('');
  const [state, setState] = useState<'all' | 'submitted' | 'released'>('all');
  const params = new URLSearchParams({ from, to, group, ...(customer ? { customer } : {}), ...(cost ? { costCenter: cost } : {}), ...(state !== 'all' ? { state } : {}) });
  const q = useQuery({ queryKey: ['time-evaluation', ws, params.toString()], queryFn: () => api.get<TimeEvaluationDto>(`/api/workspaces/${ws}/time-evaluation?${params}`), enabled: !!ws && from <= to });
  const d = q.data;
  const preset = (f: string, t2: string) => { setFrom(f); setTo(t2); };
  if (!workspaces.length) return <EmptyState>{t('times.noWorkspace')}</EmptyState>;
  return (
    <>
    <Section title={t('times.evaluation')} data-time-evaluation="">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {workspaces.length > 1 && (
            <Field label={t('times.workspace')}><Select value={ws} onChange={(e) => setWs(e.target.value)}>{workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>
          )}
          <Field label={t('times.from')}><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label={t('times.to')}><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label={t('times.groupBy')}>
            <Select value={group} onChange={(e) => setGroup(e.target.value as TimeReportGroup)} data-eval-group="">
              {TIME_REPORT_GROUPS.map((g) => <option key={g} value={g}>{t(`times.group.${g}` as MessageKey)}</option>)}
            </Select>
          </Field>
          <Field label={t('times.state')}>
            <Select value={state} onChange={(e) => setState(e.target.value as typeof state)}>
              <option value="all">{t('times.stateAll')}</option>
              <option value="submitted">{t('times.stateSubmitted')}</option>
              <option value="released">{t('times.stateReleased')}</option>
            </Select>
          </Field>
          {d && d.customers.length > 0 && (
            <Field label={t('times.customer')}><Select value={customer} onChange={(e) => setCustomer(e.target.value)}><option value="">{t('times.allCustomers')}</option>{d.customers.map((c) => <option key={c} value={c}>{c}</option>)}<option value="—">{t('times.none')}</option></Select></Field>
          )}
          {d && d.costCenters.length > 0 && (
            <Field label={t('times.costCenter')}><Select value={cost} onChange={(e) => setCost(e.target.value)}><option value="">{t('times.allCostCenters')}</option>{d.costCenters.map((c) => <option key={c} value={c}>{c}</option>)}<option value="—">{t('times.none')}</option></Select></Field>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => preset(monthStart(today), monthEnd(today))}>{t('times.thisMonth')}</Button>
          <Button variant="ghost" onClick={() => { const p = monthStart(addDays(monthStart(today), -1)); preset(p, monthEnd(p)); }}>{t('times.lastMonth')}</Button>
          <Button variant="ghost" onClick={() => preset(`${today.slice(0, 4)}-01-01`, `${today.slice(0, 4)}-12-31`)}>{t('times.thisYear')}</Button>
        </div>
        {q.isError ? <Notice kind="error">{q.error instanceof ApiError ? q.error.message : t('error.generic')}</Notice> : !d ? <ViewSkeleton kind="table" /> : (
          <>
            <p className="text-sm text-zinc-500" data-eval-scope={d.scope}>{t(d.scope === 'workspace' ? 'times.scopeWorkspace' : 'times.scopeLead', { n: d.projects })}</p>
            {d.rows.length === 0 ? <EmptyState>{t(d.projects ? 'times.evalEmpty' : 'times.evalNoProjects')}</EmptyState> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-eval-table="">
                  <caption className="sr-only">{t('times.evaluation')}</caption>
                  <thead><tr className="border-b border-zinc-200 text-left dark:border-zinc-800">
                    <th scope="col" className="py-2 pr-3 font-medium">{t(`times.group.${d.group}` as MessageKey)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t('times.col.draft')}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t('times.col.submitted')}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t('times.col.released')}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t('times.col.billable')}</th>
                  </tr></thead>
                  <tbody>
                    {d.rows.map((r) => (
                      <tr key={r.key} className="border-b border-zinc-100 dark:border-zinc-800" data-eval-row={r.label}>
                        <th scope="row" className="py-2 pr-3 text-left font-normal">{r.label === '—' ? t('times.none') : r.label}</th>
                        <td className="px-2 py-2 text-right tabular-nums">{hours(r.draftMinutes)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{hours(r.submittedMinutes)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{hours(r.releasedMinutes)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{hours(r.billableMinutes)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr className="font-medium">
                    <th scope="row" className="py-2 pr-3 text-left">{t('times.total')}</th>
                    <td className="px-2 py-2 text-right tabular-nums">{hours(d.total.draftMinutes)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{hours(d.total.submittedMinutes)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{hours(d.total.releasedMinutes)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{hours(d.total.billableMinutes)}</td>
                  </tr></tfoot>
                </table>
              </div>
            )}
            <p className="text-xs text-zinc-500">{t('times.hoursHint')}</p>
            {d.projects > 0 && (
              <a href={`/api/workspaces/${ws}/time-evaluation?${params}&format=csv`} download className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 px-3 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800" data-eval-csv="">
                <Download className="size-4" aria-hidden />{t('times.csv')}
              </a>
            )}
          </>
        )}
      </div>
    </Section>
    {/* ADR 0344: hour budgets of the projects in scope, month of the chosen start */}
    <QuotaList ws={ws} month={from.slice(0, 7)} />
    </>
  );
}
