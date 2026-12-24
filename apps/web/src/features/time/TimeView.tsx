import '../../i18n/deLazy.js';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, ChevronLeft, ChevronRight, FileCheck2, Lock, Play, Send, Square, Timer } from 'lucide-react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { ProjectSnapshotDto, TimeEntryDto, TimeOverviewDto, TimeReportDto, TimeSummaryRow } from '@werft/contracts';
import { addDays, todayIn } from '@werft/domain';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { useMe } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { EmptyState, Section, ToolHeader, ViewSwitch } from '../../ui/Tool.js';
import { formatMinutes, parseDuration, reloadTime, timeKey } from './timeShared.js';
import { TimeInsights } from './TimeInsights.js';
import { CostOffer, CostSheet, RatesSection, useOpenCosts } from './TimeCosts.js';
import { TimeBilling } from './TimeBilling.js';
import { TimeQuota } from './TimeQuota.js';

/**
 * Zeit & Nachweise (W6/G07, ADR 0085): eigene Zeiten erfassen (Timer oder Dauer), Entwürfe einreichen, Auswertung nach
 * Person/Tätigkeit/Aufgabe – Entwürfe und Eingereichtes getrennt. Die Leitung gibt Nachweise als feste Fassung frei.
 */
const ZONE = 'Europe/Berlin';
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
const monthEnd = (start: string) => addDays(monthStart(addDays(start, 32)), -1);
const monthLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { month: 'long', year: 'numeric' });

type TimeSection = 'erfassen' | 'auswerten' | 'nachweise';

export function TimeView({ snapshot, section = 'erfassen' }: { snapshot: ProjectSnapshotDto; section?: TimeSection }) {
  const pid = snapshot.project.id;
  const rights = useRights();
  const me = useMe().data?.user.id;
  const navigate = useNavigate();
  const [from, setFrom] = useState(() => monthStart(todayIn(ZONE)));
  const to = monthEnd(from);
  const q = useQuery({ queryKey: timeKey(pid, from), queryFn: () => api.get<TimeOverviewDto>(`/api/projects/${pid}/time?from=${from}&to=${to}`), enabled: !rights.guest });
  const [editing, setEditing] = useState<TimeEntryDto | null>(null);
  const [summary, setSummary] = useState<'person' | 'activity' | 'task'>('activity');
  const byDay = useMemo(() => {
    const m = new Map<string, TimeEntryDto[]>();
    for (const e of q.data?.entries ?? []) m.set(e.day, [...(m.get(e.day) ?? []), e]);
    return [...m.entries()];
  }, [q.data]);
  if (rights.guest)
    return (
      <EmptyState>
        <Lock className="mx-auto mb-2 size-5" aria-hidden />
        {t('time.locked')}
      </EmptyState>
    );
  if (!q.data) return (q.error ? <LoadError onRetry={() => void q.refetch()} /> : <ViewSkeleton kind="table" />);
  const d = q.data;
  const myDrafts = d.entries.filter((e) => e.state === 'draft' && e.userId === me).length;
  const rows: TimeSummaryRow[] = summary === 'person' ? d.byPerson : summary === 'activity' ? d.byActivity : d.byTask;
  const showReports = d.lead || d.reports.length > 0;
  const current: TimeSection = section === 'nachweise' && !showReports ? 'erfassen' : section;
  const go = (b: TimeSection) => void navigate({ to: '/p/$projectId/zeit', params: { projectId: pid }, search: b === 'erfassen' ? {} : { bereich: b } });
  const sum = (k: 'submittedMinutes' | 'draftMinutes') => d.byActivity.reduce((n, r) => n + r[k], 0);
  async function submitAll() {
    try {
      const r = await api.post<{ count: number }>(`/api/projects/${pid}/time-submit`, { opId: newOpId(), from, to });
      toast(t('time.submitted', { n: r.count }));
      reloadTime(pid);
    } catch (x) {
      fail(x);
    }
  }
  const month = (
    <div className="flex items-center gap-1">
      <Button variant="ghost" onClick={() => setFrom(monthStart(addDays(from, -1)))} aria-label={t('time.prevMonth')}>
        <ChevronLeft className="size-4" aria-hidden />
      </Button>
      <span className="text-sm font-medium" data-time-month="">
        {monthLabel(from)}
      </span>
      <Button variant="ghost" onClick={() => setFrom(monthStart(addDays(to, 1)))} aria-label={t('time.nextMonth')}>
        <ChevronRight className="size-4" aria-hidden />
      </Button>
    </div>
  );
  return (
    <div className="space-y-6" data-time="" data-time-section={current}>
      <ToolHeader
        views={
          <ViewSwitch
            semantics="nav"
            label={t('time.sections')}
            value={current}
            onChange={go}
            data-time-views=""
            items={[
              { id: 'erfassen' as TimeSection, label: t('time.section.erfassen'), icon: <Timer className="size-4" aria-hidden />, href: `/p/${pid}/zeit` },
              { id: 'auswerten' as TimeSection, label: t('time.section.auswerten'), icon: <BarChart3 className="size-4" aria-hidden />, href: `/p/${pid}/zeit?bereich=auswerten` },
              ...(showReports ? [{ id: 'nachweise' as TimeSection, label: t('time.section.nachweise'), icon: <FileCheck2 className="size-4" aria-hidden />, href: `/p/${pid}/zeit?bereich=nachweise` }] : []),
            ]}
          />
        }
        filters={month}
        primary={
          current === 'erfassen' && myDrafts > 0 ? (
            <Button onClick={() => void submitAll()} data-time-submit="">
              <Send className="size-4" aria-hidden /> {t('time.submitDrafts', { n: myDrafts })}
            </Button>
          ) : undefined
        }
      />
      {/* ADR 0246: insight strip – hideable */}
      <TimeInsights pid={pid} month={d} monthLabel={monthLabel(from)} />

      {current === 'erfassen' && (
        <>
          <Section title={t('time.capture')} hint={t('time.captureHint')} data-time-capture="">
            <TimerCard pid={pid} timer={d.timer} activities={d.activities} />
            <EntryForm pid={pid} activities={d.activities} />
          </Section>
          <Section title={t(d.lead ? 'time.entriesAll' : 'time.entriesMine')} count={d.entries.length}>
            {byDay.length === 0 && <EmptyState>{t('time.noEntries')}</EmptyState>}
            {byDay.map(([dd, list]) => (
              <div key={dd} className="space-y-1">
                <h3 className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">{day(dd)}</h3>
                <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                  {list.map((e) => (
                    <li key={e.id}>
                      <button type="button" onClick={() => setEditing(e)} className="flex w-full min-w-0 items-center gap-3 px-3 py-2 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-900" data-time-entry={e.state}>
                        <span className="w-16 shrink-0 font-medium tabular-nums">{formatMinutes(e.minutes)}</span>
                        <span className="min-w-0 flex-1 truncate">{[d.lead ? e.userName : null, e.taskTitle, e.activity, e.note].filter(Boolean).join(' · ') || t('time.noActivity')}</span>
                        {e.corrections > 0 && <span className="shrink-0 text-xs text-amber-700 dark:text-amber-400">{t('time.corrected', { n: e.corrections })}</span>}
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${e.state === 'draft' ? 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300' : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'}`}>{t(`time.state.${e.state}` as MessageKey)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </Section>
        </>
      )}

      {current === 'auswerten' && d.lead && <TimeQuota pid={pid} month={from.slice(0, 7)} />}
      {current === 'auswerten' && <TimeBilling pid={pid} lead={d.lead} />}
      {current === 'auswerten' && (
        <Section
          title={t('time.summary')}
          data-time-evaluate=""
          actions={
            <ViewSwitch
              label={t('time.groupBy')}
              value={summary}
              onChange={setSummary}
              items={(d.lead ? (['person', 'activity', 'task'] as const) : (['activity', 'task'] as const)).map((x) => ({ id: x, label: t(`time.by.${x}` as MessageKey) }))}
            />
          }
        >
          <dl className="grid grid-cols-2 gap-4 sm:max-w-md" data-time-totals="">
            <div>
              <dt className="text-xs text-zinc-500">{t('time.submittedCol')}</dt>
              <dd className="text-2xl font-semibold tabular-nums">{formatMinutes(sum('submittedMinutes'))}</dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-500">{t('time.draftCol')}</dt>
              <dd className="text-2xl font-semibold text-zinc-500 tabular-nums">{formatMinutes(sum('draftMinutes'))}</dd>
            </div>
          </dl>
          {rows.length === 0 ? (
            <EmptyState>{t('time.noEntries')}</EmptyState>
          ) : (
            <table className="w-full text-sm" data-time-summary="">
              <thead>
                <tr className="text-left text-xs text-zinc-500">
                  <th className="py-1 font-normal">{t(`time.by.${summary}` as MessageKey)}</th>
                  <th className="py-1 text-right font-normal">{t('time.submittedCol')}</th>
                  <th className="py-1 text-right font-normal">{t('time.draftCol')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {rows.map((r) => (
                  <tr key={r.key || '_'} data-time-row={r.label || '–'}>
                    <td className="py-2">{r.label || <span className="text-zinc-500">{t(summary === 'task' ? 'time.noTask' : 'time.noActivity')}</span>}</td>
                    <td className="py-2 text-right tabular-nums">{formatMinutes(r.submittedMinutes)}</td>
                    <td className="py-2 text-right text-zinc-500 tabular-nums">{formatMinutes(r.draftMinutes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      )}

      {current === 'nachweise' && <Reports pid={pid} data={d} from={from} to={to} snapshot={snapshot} />}
      {current === 'nachweise' && d.lead && <RatesSection pid={pid} snapshot={snapshot} />}
      {editing && (
        <Sheet open onClose={() => setEditing(null)} title={t('time.editEntry')}>
          <EditEntry pid={pid} entry={editing} activities={d.activities} onDone={() => setEditing(null)} />
        </Sheet>
      )}
    </div>
  );
}

function TimerCard({ pid, timer, activities }: { pid: string; timer: TimeOverviewDto['timer']; activities: string[] }) {
  const [activity, setActivity] = useState('');
  const [ask, setAsk] = useState<string | null>(null);
  const [minutes, setMinutes] = useState('');
  const [, tick] = useState(0);
  useEffect(() => {
    const i = setInterval(() => tick((x) => x + 1), 30000);
    return () => clearInterval(i);
  }, []);
  async function start(sw = false) {
    try {
      await api.post(`/api/projects/${pid}/timer/start`, { opId: newOpId(), activity: activity.trim() || null, ...(sw ? { switch: true } : {}) });
      reloadTime(pid);
    } catch (x) {
      fail(x);
    }
  }
  async function stop(body: object = {}) {
    try {
      const r = await api.post<{ entry: { minutes: number } | null }>(`/api/projects/${pid}/timer/stop`, { opId: newOpId(), ...body });
      setAsk(null);
      if (r.entry) toast(t('time.stopped', { d: formatMinutes(r.entry.minutes) }));
      reloadTime(pid);
    } catch (x) {
      if (x instanceof ApiError && x.body.fieldErrors?.minutes) setAsk(x.message);
      else fail(x);
    }
  }
  if (timer) {
    const ran = Math.max(0, Math.floor((Date.now() - new Date(timer.startedAt).getTime()) / 60000));
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-sm dark:border-emerald-800 dark:bg-emerald-950/40" data-timer="">
        <span className="font-medium tabular-nums">{formatMinutes(ran)}</span>
        <span className="min-w-0 flex-1 truncate">{[timer.taskTitle, timer.activity].filter(Boolean).join(' · ') || t('time.timerRunning')}</span>
        <Button onClick={() => void stop()} data-timer-stop="">
          <Square className="size-4" aria-hidden /> {t('time.stop')}
        </Button>
        <Button variant="ghost" onClick={() => void stop({ discard: true })}>
          {t('time.discard')}
        </Button>
        {ask && (
          <form
            className="flex w-full flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const m = parseDuration(minutes);
              if (!m) return toast(t('time.badDuration'), { kind: 'error' });
              void stop({ minutes: m });
            }}
            data-timer-ask=""
          >
            <Notice>{ask}</Notice>
            <Input value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="1:30" aria-label={t('time.durationLabel')} className="w-24" />
            <Button type="submit" variant="primary">
              {t('time.book')}
            </Button>
          </form>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-end gap-2" data-timer-idle="">
      <label className="min-w-0 flex-1 space-y-1">
        <span className="block text-sm font-medium">{t('time.timerActivity')}</span>
        <Input value={activity} onChange={(e) => setActivity(e.target.value)} list="time-activities" maxLength={80} placeholder={t('time.activityPlaceholder')} />
      </label>
      <Button onClick={() => void start()} data-timer-start="">
        <Play className="size-4" aria-hidden /> {t('time.start')}
      </Button>
      <datalist id="time-activities">
        {activities.map((a) => (
          <option key={a} value={a} />
        ))}
      </datalist>
    </div>
  );
}

function EntryForm({ pid, activities }: { pid: string; activities: string[] }) {
  const [f, setF] = useState({ day: todayIn(ZONE), duration: '', activity: '', note: '' });
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const minutes = parseDuration(f.duration);
    if (!minutes) return toast(t('time.badDuration'), { kind: 'error' });
    setBusy(true);
    try {
      await api.post(`/api/projects/${pid}/time`, { opId: newOpId(), id: newUuid(), day: f.day, minutes, activity: f.activity.trim() || null, note: f.note.trim() || null });
      setF((x) => ({ ...x, duration: '', note: '' }));
      reloadTime(pid);
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[10rem_7rem_minmax(0,1fr)_minmax(0,1fr)_auto]" data-time-form="" aria-label={t('time.manual')}>
      <Field label={t('time.day')}>
        <Input type="date" required value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
      </Field>
      <Field label={t('time.durationLabel')}>
        <Input required value={f.duration} onChange={(e) => setF({ ...f, duration: e.target.value })} placeholder="1:30" title={t('time.durationHint')} />
      </Field>
      <Field label={t('time.activity')}>
        <Input value={f.activity} onChange={(e) => setF({ ...f, activity: e.target.value })} list="time-activities" maxLength={80} placeholder={t('time.activityPlaceholder')} />
      </Field>
      <Field label={t('time.note')}>
        <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={1000} placeholder={t('time.notePlaceholder')} />
      </Field>
      <Button type="submit" variant="primary" busy={busy} className="col-span-2 sm:col-span-1">
        {t('time.book')}
      </Button>
      <datalist id="time-activities">
        {activities.map((a) => (
          <option key={a} value={a} />
        ))}
      </datalist>
    </form>
  );
}

function EditEntry({ pid, entry: e, activities, onDone }: { pid: string; entry: TimeEntryDto; activities: string[]; onDone: () => void }) {
  const [f, setF] = useState({ day: e.day, duration: formatMinutes(e.minutes).replace(' h', ''), activity: e.activity ?? '', note: e.note ?? '', state: e.state, reason: '' });
  const submitted = e.state === 'submitted';
  async function save(ev: FormEvent) {
    ev.preventDefault();
    const minutes = parseDuration(f.duration);
    if (!minutes) return toast(t('time.badDuration'), { kind: 'error' });
    try {
      await api.patch(`/api/projects/${pid}/time/${e.id}`, { opId: newOpId(), expectedVersion: e.version, patch: { day: f.day, minutes, activity: f.activity.trim() || null, note: f.note.trim() || null, state: f.state }, ...(f.reason.trim() ? { reason: f.reason.trim() } : {}) });
      reloadTime(pid);
      onDone();
    } catch (x) {
      fail(x);
    }
  }
  async function remove() {
    try {
      await api.del(`/api/projects/${pid}/time/${e.id}`, { opId: newOpId(), ...(f.reason.trim() ? { reason: f.reason.trim() } : {}) });
      reloadTime(pid);
      onDone();
    } catch (x) {
      fail(x);
    }
  }
  return (
    <form onSubmit={(ev) => void save(ev)} className="space-y-3" data-time-edit="">
      {e.taskTitle && <p className="text-sm">{t('time.forTask', { title: e.taskTitle })}</p>}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('time.day')}>
          <Input type="date" required value={f.day} onChange={(x) => setF({ ...f, day: x.target.value })} />
        </Field>
        <Field label={t('time.durationLabel')} hint={t('time.durationHint')}>
          <Input required value={f.duration} onChange={(x) => setF({ ...f, duration: x.target.value })} />
        </Field>
      </div>
      <Field label={t('time.activity')}>
        <Input value={f.activity} list="time-activities-edit" maxLength={80} onChange={(x) => setF({ ...f, activity: x.target.value })} />
      </Field>
      <datalist id="time-activities-edit">
        {activities.map((a) => (
          <option key={a} value={a} />
        ))}
      </datalist>
      <Field label={t('time.note')}>
        <Input value={f.note} maxLength={1000} onChange={(x) => setF({ ...f, note: x.target.value })} />
      </Field>
      <Field label={t('time.stateLabel')}>
        <Select value={f.state} onChange={(x) => setF({ ...f, state: x.target.value as TimeEntryDto['state'] })}>
          <option value="draft">{t('time.state.draft')}</option>
          <option value="submitted">{t('time.state.submitted')}</option>
        </Select>
      </Field>
      {submitted && (
        <Field label={t('time.reason')} hint={t('time.reasonHint')}>
          <Input value={f.reason} maxLength={500} onChange={(x) => setF({ ...f, reason: x.target.value })} />
        </Field>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => void remove()}>
          {t('time.remove')}
        </Button>
        <Button type="submit" variant="primary">
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function Reports({ pid, data, from, to, snapshot }: { pid: string; data: TimeOverviewDto; from: string; to: string; snapshot: ProjectSnapshotDto }) {
  const [userId, setUserId] = useState('');
  const [open, setOpen] = useState<TimeReportDto | null>(null);
  const [costing, setCosting] = useState<TimeReportDto | null>(null);
  // ADR 0140: Kostenübernahme nur mit Werkzeug „Budget“, nur aus der neuesten Fassung
  const canCost = data.lead && snapshot.project.tools.includes('budget');
  const people = snapshot.members.filter((m) => m.role !== 'guest' && !m.viaLink);
  // 0.144: nach der Freigabe die Übernahme anbieten (mit Vorschau, „Später“ möglich); offene Übernahmen bleiben markiert
  const [offer, setOffer] = useState<string | null>(null);
  const openCosts = useOpenCosts(pid, canCost);
  // ADR 0168 (W2): Sprung aus der Übersicht („Kosten übernehmen“) öffnet die bestehende Übernahme mit Vorschau – einmal
  const { kosten } = useSearch({ strict: false }) as { kosten?: string };
  const nav = useNavigate();
  useEffect(() => {
    if (!kosten || !canCost) return;
    // Nachweis außerhalb des gezeigten Monats: die Übernahme lädt ihn selbst (Nummer aus der Vorschau)
    setCosting(data.reports.find((x) => x.id === kosten) ?? ({ id: kosten, number: 0 } as TimeReportDto));
    void nav({ to: '/p/$projectId/zeit', params: { projectId: pid }, search: { bereich: 'nachweise' }, replace: true });
  }, [kosten, canCost, data.reports, nav, pid]);
  async function release() {
    try {
      const r = await api.post<TimeReportDto>(`/api/projects/${pid}/time-reports`, { opId: newOpId(), id: newUuid(), from, to, userId: userId || null });
      toast(t('time.released'));
      reloadTime(pid);
      if (canCost) setOffer(r.id);
    } catch (x) {
      fail(x);
    }
  }
  return (
    <Section title={t('time.reports')} hint={t('time.releaseHint')} data-time-reports="">
      {data.lead && (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label={t('time.reportPerson')} className="w-auto">
            <option value="">{t('time.allPeople')}</option>
            {people.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </Select>
          <Button onClick={() => void release()} data-time-release="">
            {t('time.release', { month: monthLabel(from) })}
          </Button>
        </div>
      )}
      {offer && canCost && (
        <CostOffer
          pid={pid}
          reportId={offer}
          onOpen={(number) => {
            setCosting(data.reports.find((x) => x.id === offer) ?? ({ id: offer, number } as TimeReportDto));
            setOffer(null);
          }}
          onLater={() => setOffer(null)}
        />
      )}
      {data.reports.length > 0 && (
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {data.reports.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => setOpen(r)} className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-900" data-time-report={r.number}>
                <span className="font-medium">{t('time.reportNo', { n: r.number })}</span>
                <span className="text-zinc-500">
                  {day(r.from)} – {day(r.to)} · {r.userName ?? t('time.allPeople')}
                </span>
                <span className="flex-1" />
                <span className="tabular-nums">{formatMinutes(r.totalMinutes)}</span>
                {r.supersededBy ? <span className="text-xs text-zinc-500">{t('time.superseded')}</span> : r.changedSince && <span className="text-xs text-amber-700 dark:text-amber-400" data-report-changed="">{t('time.changedSince')}</span>}
                {openCosts.get(r.id) !== undefined && (
                  <span className="rounded-full bg-amber-100 px-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200" data-report-costs-open={openCosts.get(r.id)}>
                    {t('costs.openBadge')}
                  </span>
                )}
              </button>
              {canCost && !r.supersededBy && (
                <div className="px-3 pb-2">
                  <Button variant="ghost" onClick={() => setCosting(r)} data-time-report-costs={r.number}>
                    {t('costs.transferOpen')}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {costing && <CostSheet pid={pid} report={costing} onClose={() => setCosting(null)} />}
      {open && (
        <Sheet open onClose={() => setOpen(null)} title={t('time.reportNo', { n: open.number })} wide>
          <div className="space-y-3" data-time-report-sheet="">
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('time.reportFrozen', { when: new Date(open.releasedAt).toLocaleString(locale) })}</p>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {open.entries.map((x) => (
                  <tr key={x.id}>
                    <td className="py-2 pr-2 whitespace-nowrap text-zinc-500">{day(x.day)}</td>
                    <td className="py-2 pr-2">{[x.userName, x.taskTitle, x.activity, x.note].filter(Boolean).join(' · ')}</td>
                    <td className="py-2 text-right tabular-nums">{formatMinutes(x.minutes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-right text-sm font-semibold tabular-nums">{t('time.total', { d: formatMinutes(open.totalMinutes) })}</p>
          </div>
        </Sheet>
      )}
    </Section>
  );
}
