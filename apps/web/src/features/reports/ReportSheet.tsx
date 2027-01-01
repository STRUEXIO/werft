import '../../i18n/deLazy.js';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Printer } from 'lucide-react';
import type { BaselineDto, ProjectDto, ReportDto } from '@werft/contracts';
import { AiReportDraft } from '../ai/AiReportDraft.js';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Select } from '../../ui/ui.js';

/**
 * Status report and base plan (G11, ADR 0091): living summary of the project objects, filtered by the person's
 * view.
 */
const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const money = (c: number) => euro.format(c / 100);
const day = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–');
const num = (v: number | null, unit: string | null) => (v === null ? '–' : `${v.toLocaleString(locale)}${unit ? ` ${unit}` : ''}`);

/** Printing as if on notes ()`html.werft-printing`: a copy of the report as a separate print area */
function printReport() {
  const src = document.querySelector('[data-report]');
  if (!src) return;
  document.getElementById('werft-print')?.remove();
  const root = document.createElement('div');
  root.id = 'werft-print';
  root.append(src.cloneNode(true));
  document.body.append(root);
  const done = () => {
    document.documentElement.classList.remove('werft-printing');
    root.remove();
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  document.documentElement.classList.add('werft-printing');
  window.print();
  setTimeout(() => document.documentElement.classList.contains('werft-printing') && done(), 60_000);
}

function Block({ title, children, data }: { title: string; children: ReactNode; data?: string }) {
  return (
    <section className="space-y-2 break-inside-avoid" data-report-block={data}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

export function ReportSheet({ projectId, onClose, ai = false, project = null }: { projectId: string; onClose: () => void; ai?: boolean; project?: Pick<ProjectDto, 'version' | 'role'> | null }) {
  const [baseline, setBaseline] = useState<string>('');
  const report = useQuery({ queryKey: ['p', projectId, 'report', baseline], refetchOnMount: 'always', queryFn: () => api.get<ReportDto>(`/api/projects/${projectId}/report${baseline ? `?baseline=${baseline}` : ''}`) });
  const r = report.data;
  const [printing, setPrinting] = useState(false);
  const [ready, setReady] = useState<ReportDto>();
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, [projectId, baseline]);
  useEffect(() => {
    if (!ready) return;
    setReady(undefined);
    // The print area clones the DOM, so wait for the refreshed report to commit.
    if (r === ready && !report.isError && !report.isFetching) printReport();
  }, [ready, r, report.isError, report.isFetching]);
  async function refreshAndPrint() {
    const id = ++request.current;
    setPrinting(true);
    try {
      const next = await report.refetch();
      if (request.current === id && next.isSuccess && !next.isFetching && next.fetchStatus === 'idle') setReady(next.data);
    } finally { setPrinting(false); }
  }
  const baselines = useQuery({ queryKey: ['p', projectId, 'baselines'], queryFn: () => api.get<{ items: BaselineDto[] }>(`/api/projects/${projectId}/baselines`), enabled: !!r && !r.guestView });
  return (
    <Sheet open onClose={onClose} title={t('report.title')} wide>
      {!r ? (
        <p className="text-sm text-zinc-500">{report.error ? t('error.generic') : t('common.loading')}</p>
      ) : (
        <div className="space-y-6" data-report="">
          {(report.isError || report.isPaused) && <p role="alert">{t('report.stale')} {new Date(report.dataUpdatedAt).toLocaleString(locale)}</p>}
          <div className="flex flex-wrap items-start gap-2 print:hidden">
            <p className="min-w-0 flex-1 text-xs text-zinc-500">{t(r.guestView ? 'report.guestIntro' : 'report.intro')}</p>
            <Button onClick={refreshAndPrint} disabled={printing || report.isFetching || report.isPaused} data-report-print="">
              <Printer className="size-4" aria-hidden /> {t('report.print')}
            </Button>
          </div>
          {/* F15 (ADR 0295): Draft with the AI of the instance */}
          {ai && !r.guestView && (
            <details className="rounded-lg border border-zinc-200 p-3 print:hidden dark:border-zinc-800" data-report-ai="">
              <summary className="cursor-pointer text-sm font-medium">{t('aiReport.summary')}</summary>
              <div className="mt-3"><AiReportDraft projectId={projectId} project={project} /></div>
            </details>
          )}
          <header className="space-y-1">
            <h2 className="text-lg font-semibold">{r.project.name}</h2>
            <p className="text-xs text-zinc-500">{t('report.asOf', { date: new Date(r.generatedAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })}</p>
            <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-xs text-zinc-500">{t('report.phase')}</dt>
                <dd>{t(`phase.${r.project.phase}` as MessageKey)}</dd>
              </div>
              {r.project.health && (
                <div>
                  <dt className="text-xs text-zinc-500">{t('report.health')}</dt>
                  <dd data-report-health={r.project.health.kind}>
                    {t(`health.${r.project.health.kind}` as MessageKey)}
                    {r.project.health.note && <span className="text-zinc-500"> – {r.project.health.note}</span>}
                  </dd>
                </div>
              )}
              {(r.project.startDate || r.project.endDate) && (
                <div>
                  <dt className="text-xs text-zinc-500">{t('report.period')}</dt>
                  <dd>
                    {day(r.project.startDate)} – {day(r.project.endDate)}
                  </dd>
                </div>
              )}
            </dl>
          </header>

          <Block title={t('report.tasks')} data="tasks">
            <p className="flex flex-wrap gap-x-4 text-sm tabular-nums">
              <span>
                {t('report.mainTasks')} · <b>{r.tasks.open}</b> {t('report.open')}
              </span>
              <span>
                <b>{r.tasks.done}</b> {t('report.done')}
              </span>
            </p>
            {(r.tasks.subOpen > 0 || r.tasks.subDone > 0) && (
              <p className="flex flex-wrap gap-x-4 text-sm tabular-nums">
                <span>{t('report.subtasks')} · <b>{r.tasks.subOpen}</b> {t('report.open')}</span>
                <span><b>{r.tasks.subDone}</b> {t('report.done')}</span>
              </p>
            )}
            <p className="flex flex-wrap gap-x-4 text-sm tabular-nums">
              <span className={r.tasks.overdue ? 'text-red-700 dark:text-red-400' : ''}>
                <b>{r.tasks.overdue}</b> {t('report.allOverdue')}
              </span>
              {r.approvalsPending > 0 && <span>{t('report.approvalsPending', { n: r.approvalsPending })}</span>}
            </p>
          </Block>

          {r.capacityWarning && !report.isFetching && !report.isError && !report.isPaused && (
            <Block title={t('report.overload')} data="overload">
              <p className="text-sm">{t('report.overloadHint')}</p>
              <ul className="space-y-1 text-sm">
                {r.capacityWarning.conflicts.map((item, index) => (
                  <li key={index} className="flex flex-wrap gap-x-3">
                    <span>{day(item.day)} · {item.name}</span>
                    <strong>{t('capacity.overBy', { h: (item.minutes / 60).toLocaleString(locale, { maximumFractionDigits: 2 }) + ' h' })}</strong>
                    <Link className="underline print:hidden" to="/zeiten" search={{ ansicht: 'auslastung', arbeitsgruppe: r.capacityWarning!.workspaceId, plantag: item.day }}>{t('capacity.title')}</Link>
                  </li>
                ))}
              </ul>
            </Block>
          )}

          {!r.guestView && (
            <BaselineBar projectId={projectId} report={r} items={baselines.data?.items ?? []} value={baseline} onChange={setBaseline} />
          )}

          <Block title={t('report.milestones')} data="milestones">
            {r.milestones.length === 0 ? (
              <p className="text-sm text-zinc-500">{t('report.noMilestones')}</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {r.milestones.map((m) => (
                  <li key={m.id} className="flex flex-wrap gap-x-3" data-report-milestone={m.title}>
                    <span className="w-24 shrink-0 tabular-nums text-zinc-500">{day(m.due)}</span>
                    <span className={`min-w-0 flex-1 ${m.done ? 'text-zinc-500 line-through' : ''}`}>{m.title}</span>
                    {r.baseline && m.deltaDays !== null && (
                      <span className={m.deltaDays > 0 ? 'text-red-700 dark:text-red-400' : 'text-zinc-500'}>
                        {m.deltaDays === 1 ? t('report.vsPlanOne') : m.deltaDays === -1 ? t('report.vsPlanEarlyOne') : m.deltaDays > 0 ? t('report.vsPlan', { n: m.deltaDays }) : m.deltaDays < 0 ? t('report.vsPlanEarly', { n: -m.deltaDays }) : t('report.onPlan')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Block>

          {r.baseline && (
            <Block title={t('report.changes', { name: r.baseline.name })} data="changes">
              {r.changes.length === 0 ? (
                <p className="text-sm text-zinc-500">{t('report.noChanges')}</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {r.changes.map((c) => (
                    <li key={`${c.kind}:${c.id}`} className="flex flex-wrap gap-x-3" data-report-change={c.title}>
                      <span className={`w-28 shrink-0 font-medium ${c.state === 'later' ? 'text-red-700 dark:text-red-400' : ''}`}>
                        {c.deltaDays === 1 && c.state === 'later' ? t('report.change.laterOne') : c.deltaDays === -1 && c.state === 'earlier' ? t('report.change.earlierOne') : t(`report.change.${c.state}` as MessageKey, { n: Math.abs(c.deltaDays ?? 0) })}
                      </span>
                      <span className="min-w-0 flex-1">{c.title}</span>
                      <span className="tabular-nums text-zinc-500">
                        {day(c.planned)} → {day(c.current)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Block>
          )}

          {(r.decisions.open.length > 0 || r.decisions.decided.length > 0) && (
            <Block title={t('report.decisions')} data="decisions">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <h4 className="text-xs text-zinc-500">{t('report.decisionsOpen')}</h4>
                  <ul className="text-sm">{r.decisions.open.length ? r.decisions.open.map((d) => <li key={d.id}>{d.title}{d.due && <span className="text-zinc-500"> · {day(d.due)}</span>}</li>) : <li className="text-zinc-500">{t('report.none')}</li>}</ul>
                </div>
                <div>
                  <h4 className="text-xs text-zinc-500">{t('report.decisionsDecided')}</h4>
                  <ul className="text-sm">{r.decisions.decided.length ? r.decisions.decided.map((d) => <li key={d.id}>{d.title}</li>) : <li className="text-zinc-500">{t('report.none')}</li>}</ul>
                </div>
              </div>
            </Block>
          )}

          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            <Block title={t('report.goals')} data="goals">
              {r.goals.length === 0 ? (
                <p className="text-sm text-zinc-500">{t('report.noGoals')}</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {r.goals.map((g) => (
                    <li key={g.id} data-report-goal={g.title}>
                      <span className="font-medium">{g.title}</span>
                      <span className="block text-xs text-zinc-500">
                        {t(`goals.gstate.${g.state}` as MessageKey)} · {num(g.current, g.unit)} / {num(g.target, g.unit)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Block>
            <Block title={t('report.risks')} data="risks">
              {r.risks.length === 0 ? (
                <p className="text-sm text-zinc-500">{t('report.noRisks')}</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {r.risks.map((x) => (
                    <li key={x.id} data-report-risk={x.title}>
                      <span className="font-medium">{x.title}</span>
                      <span className="block text-xs text-zinc-500">
                        {t('goals.assessment', { p: t(`goals.level.${x.probability}` as MessageKey), s: t(`goals.level.${x.severity}` as MessageKey) })}
                        {x.reviewDue && <span className="text-red-700 dark:text-red-400"> · {t('report.reviewDue')}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Block>
          </div>

          {r.budget && (
            <Block title={t('report.budget')} data="budget">
              <dl className="grid grid-cols-2 gap-2 text-sm tabular-nums sm:grid-cols-4">
                {(
                  [
                    ['budget.plan', r.budget.planCents],
                    ['budget.actual', r.budget.actualCents],
                    ['budget.open', r.budget.openCommittedCents],
                    ['budget.available', r.budget.availableCents],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-xs text-zinc-500">{t(k)}</dt>
                    <dd className={v < 0 ? 'text-red-700 dark:text-red-400' : ''}>{money(v)}</dd>
                  </div>
                ))}
              </dl>
              {r.pendingTime && (
                <div className="space-y-1 border-t pt-2 text-sm" data-report-time="">
                  <dl className="grid grid-cols-2 gap-2 tabular-nums">
                    <div>
                      <dt className="text-xs text-zinc-500">{t('report.pendingTime')}</dt>
                      <dd>{money(r.pendingTime.deltaCents)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-zinc-500">{t('report.afterTime')}</dt>
                      <dd className={r.budget.availableCents < r.pendingTime.deltaCents ? 'font-semibold text-red-700 dark:text-red-400' : ''}>
                        {money(r.budget.availableCents - r.pendingTime.deltaCents)}
                      </dd>
                    </div>
                  </dl>
                  {r.pendingTime.unratedMinutes > 0 && (
                    <p>{t('report.unratedTime', { hours: (r.pendingTime.unratedMinutes / 60).toLocaleString(locale, { maximumFractionDigits: 2 }) })}</p>
                  )}
                </div>
              )}
            </Block>
          )}

          <Block title={t('report.events')} data="events">
            {r.events.length === 0 ? (
              <p className="text-sm text-zinc-500">{t('report.noEvents')}</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {r.events.map((e) => (
                  <li key={e.id} className="flex gap-3">
                    <span className="w-32 shrink-0 tabular-nums text-zinc-500">
                      {day(e.startDay)}
                      {e.startTime ? ` ${e.startTime}` : ''}
                    </span>
                    <span className="min-w-0 flex-1">{e.title}</span>
                  </li>
                ))}
              </ul>
            )}
          </Block>
        </div>
      )}
    </Sheet>
  );
}

function BaselineBar({ projectId, report: r, items, value, onChange }: { projectId: string; report: ReportDto; items: BaselineDto[]; value: string; onChange: (id: string) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const opId = newOpId();
    const id = newUuid();
    try {
      await api.post(`/api/projects/${projectId}/baselines`, { opId, id, name: name.trim() || t('report.baselineDefault', { date: day(r.today) }) });
      setName('');
      await queryClient.invalidateQueries({ queryKey: ['p', projectId, 'baselines'] });
      onChange(id);
      toast(t('report.baselineCreated'));
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Block title={t('report.baseline')} data="baseline">
      <div className="space-y-2 print:hidden">
        {items.length > 0 && (
          <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={t('report.baseline')} data-baseline-select="">
            <option value="">{t('report.noBaseline')}</option>
            {items.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({new Date(b.createdAt).toLocaleDateString(locale)})
              </option>
            ))}
          </Select>
        )}
        {r.canBaseline && (
          <form onSubmit={(e) => void create(e)} className="flex gap-2" data-baseline-form="">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder={t('report.baselineDefault', { date: day(r.today) })} aria-label={t('report.baselineName')} className="min-w-0 flex-1" />
            <Button type="submit" disabled={busy}>
              {t('report.baselineCreate')}
            </Button>
          </form>
        )}
        <p className="text-xs text-zinc-500">{t('report.baselineHint')}</p>
      </div>
      {r.baseline && <p className="hidden text-sm print:block">{r.baseline.name}</p>}
    </Block>
  );
}
