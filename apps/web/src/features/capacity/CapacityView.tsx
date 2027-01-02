import '../../i18n/deLazy.js';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearch } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CapacityForecastDto, DemandPlansDto, CapacityDto, CapacityPersonDto } from '@werft/contracts';
import { addDays, todayIn } from '@werft/domain';
import { locale, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { useMe } from '../../platform/queries.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { RequestActions, TeamRequests } from './Requests.js';
import { compareWeeks } from './demand.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { EmptyState, Section } from '../../ui/Tool.js';

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const weekday = (d: string) => (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7;
const monday = (d: string) => addDays(d, -weekday(d));
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'numeric' });
const weekLabel = (d: string) => t('capacity.weekCol', { date: new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'numeric' }) });
export const hoursOf = (m: number) => `${(m / 60).toLocaleString(locale, { maximumFractionDigits: 2 })} h`;

interface Col {
  key: string;
  label: string;
  days: string[];
}

/** One cell: planned / available; over-planned is marked in words, not only by colour */
function Cell({ planned, available }: { planned: number; available: number | null }) {
  const over = available !== null && planned > available;
  return (
    <span className={over ? 'font-semibold text-red-700 dark:text-red-300' : planned === 0 ? 'text-zinc-500' : ''}>
      {hoursOf(planned)}
      <span className="text-zinc-500"> / {available === null ? '?' : hoursOf(available)}</span>
      {over && <span className="sr-only"> {t('capacity.over')}</span>}
    </span>
  );
}

function sumCol(p: CapacityPersonDto, col: Col) {
  const ds = p.days.filter((d) => col.days.includes(d.day));
  const known = ds.every((d) => d.available !== null);
  return { planned: ds.reduce((n, d) => n + d.planned, 0), available: known ? ds.reduce((n, d) => n + (d.available ?? 0), 0) : null };
}

function Remaining({ p }: { p: CapacityPersonDto }) {
  if (p.remaining === null) return <span className="text-zinc-500">{t('capacity.unknown')}</span>;
  if (p.remaining < 0) return <span className="font-semibold text-red-700 dark:text-red-300">{t('capacity.overBy', { h: hoursOf(-p.remaining) })}</span>;
  return <span>{t('capacity.free', { h: hoursOf(p.remaining) })}</span>;
}

/** F11 (ADR 0289): capacity of the own person or the team for a week or four weeks */
export function CapacityView() {
  const me = useMe().data;
  const workspaces = (me?.workspaces ?? []).filter((w) => w.role && w.role !== 'guest');
  const { arbeitsgruppe, plantag } = useSearch({ from: '/zeiten' });
  const [ws, setWs] = useState(() => workspaces.find(w => w.id === arbeitsgruppe)?.id ?? workspaces[0]?.id ?? '');
  const [from, setFrom] = useState(() => monday(plantag && Number.isFinite(Date.parse(plantag)) ? plantag : todayIn(ZONE)));
  const [span, setSpan] = useState<1 | 4>(1);
  const [led, setLed] = useState('');
  const [teamId, setTeamId] = useState('');
  const to = addDays(from, span * 7 - 1);
  const params = new URLSearchParams({ from, to, ...(led ? { led } : teamId ? { team: teamId } : {}) });
  const q = useQuery({ queryKey: led ? ['capacity', ws, 'led', params.toString()] : ['capacity', ws, params.toString()], queryFn: ({ signal }) => api.get<CapacityDto>(`/api/workspaces/${ws}/capacity?${params}`, { signal }), enabled: !!ws, refetchInterval: 30000, ...(led ? { gcTime: 0, retry: false, refetchOnWindowFocus: 'always' as const } : {}) });
  const d = q.data;
  const until = d?.ledTeams?.find(team => team.id === led)?.until;
  useEffect(() => {
    if (!until) return;
    const expire = () => {
      if (Date.now() >= Date.parse(until)) setLed('');
    };
    const timer = window.setTimeout(expire, Math.min(2147483647, Math.max(0, Date.parse(until) - Date.now())));
    window.addEventListener('focus', expire);
    return () => { window.clearTimeout(timer); window.removeEventListener('focus', expire); };
  }, [until, q.dataUpdatedAt]);
  if (!workspaces.length) return <EmptyState>{t('times.noWorkspace')}</EmptyState>;
  const days = Array.from({ length: span * 7 }, (_, i) => addDays(from, i));
  const cols: Col[] =
    span === 1
      ? days.map((day) => ({ key: day, label: dayLabel(day), days: [day] }))
      : Array.from({ length: 4 }, (_, i) => ({ key: days[i * 7]!, label: weekLabel(days[i * 7]!), days: days.slice(i * 7, i * 7 + 7) }));
  const isAdmin = workspaces.find((w) => w.id === ws)?.role === 'admin';
  const own = d?.people.find((p) => p.userId === me?.user.id);
  return (
    <Section
      title={t('capacity.title')}
      data-capacity=""
      actions={
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" onClick={() => setFrom(addDays(from, -7 * span))} aria-label={t('capacity.prev')}><ChevronLeft className="size-4" aria-hidden /></Button>
          <Button variant="ghost" onClick={() => setFrom(monday(todayIn(ZONE)))}>{t('times.thisWeek')}</Button>
          <Button variant="ghost" onClick={() => setFrom(addDays(from, 7 * span))} aria-label={t('capacity.next')}><ChevronRight className="size-4" aria-hidden /></Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {workspaces.length > 1 && (
            <Field label={t('times.workspace')}><Select value={ws} onChange={(e) => { setWs(e.target.value); setLed(''); setTeamId(''); }}>{workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>
          )}
          <Field label={t('capacity.span')}>
            <Select value={String(span)} onChange={(e) => setSpan(e.target.value === '4' ? 4 : 1)} data-capacity-span="">
              <option value="1">{t('capacity.span1')}</option>
              <option value="4">{t('capacity.span4')}</option>
            </Select>
          </Field>
          {d && d.scope === 'team' && d.teams.length > 0 && (
            <Field label={t('capacity.team')}>
              <Select value={teamId} onChange={(e) => setTeamId(e.target.value)} data-capacity-team="">
                <option value="">{t('capacity.allPeople')}</option>
                {d.teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </Select>
            </Field>
          )}
        </div>
        <p className="text-sm text-zinc-500">{t('times.weekOf', { from: dayLabel(from), to: dayLabel(to) })}</p>
        {!q.isError && !!d?.escalations?.length && <aside className="rounded-lg border p-3 text-sm" role="status">
          <b>{t('admin.overdueTeams')}</b>
          {d.escalations.map(team => <p key={team.teamId}>{team.name} · {team.count}</p>)}
          <p>{t('admin.reviewTeams')}</p>
        </aside>}
        {led && <Button variant="ghost" onClick={() => setLed('')}>{t('capacity.back')}</Button>}
        {!q.isError && d?.enabled && !!d.ledTeams?.length && (
          <div className="flex flex-wrap gap-2">
            {d.ledTeams.map(team => (
              <Button key={team.id} variant={led === team.id ? 'primary' : 'ghost'} aria-pressed={led === team.id} onClick={() => setLed(team.id)}>
                {t('capacity.mine')} · {team.name}
                {team.until && ' · ' + t('admin.deputyUntil') + ' ' + new Date(team.until).toLocaleString(locale)}
              </Button>
            ))}
          </div>
        )}
        {q.isError ? (
          q.error instanceof ApiError ? <Notice kind="error">{q.error.message}</Notice> : <LoadError onRetry={() => void q.refetch()} />
        ) : !d ? (
          <ViewSkeleton kind="table" />
        ) : !d.enabled ? (
          <Notice kind="info">
            <span data-capacity-off="">{t(isAdmin ? 'capacity.offAdmin' : 'capacity.off')}</span>
            {isAdmin && <> <Link to="/w/$workspaceId/einstellungen" params={{ workspaceId: ws }} className="underline">{t('capacity.toSettings')}</Link></>}
          </Notice>
        ) : (
          d.scope === 'led' ? <TeamSummary people={d.people} ws={ws} teamId={led} /> :
          <>
            <p className="text-sm text-zinc-500" data-capacity-scope={d.scope}>{t(d.scope === 'team' ? 'capacity.scopeTeam' : 'capacity.scopeSelf')}</p>
            {d.scope === 'team' && d.people.length > 0 && (
              <Demand key={ws + teamId + from + span} data={d} ws={ws} team={teamId} />
            )}
            {own && own.available === null && (
              <Notice kind="info"><span data-capacity-no-pattern="">{t('capacity.noPattern')}</span></Notice>
            )}
            {d.people.length === 0 ? <EmptyState>{t('capacity.empty')}</EmptyState> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-capacity-table="">
                  <caption className="sr-only">{t('capacity.title')}</caption>
                  <thead>
                    <tr className="border-b border-zinc-200 text-left dark:border-zinc-800">
                      <th scope="col" className="py-2 pr-3 font-medium">{t('capacity.person')}</th>
                      {cols.map((c) => <th key={c.key} scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">{c.label}</th>)}
                      <th scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">{t('capacity.sum')}</th>
                      <th scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">{t('capacity.remaining')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.people.map((p) => (
                      <tr key={p.userId} className="border-b border-zinc-100 align-top dark:border-zinc-800" data-capacity-row={p.name}>
                        <th scope="row" className="py-2 pr-3 text-left font-normal">
                          <details>
                            <summary className="cursor-pointer break-words font-medium">{p.name}</summary>
                            {!!p.reserved && <p>{t('capacity.reserved')} · {hoursOf(p.reserved)}</p>}
                            {p.items.length === 0 && !p.reserved ? <p className="mt-1 text-xs text-zinc-500">{t('capacity.nothingPlanned')}</p> : (
                              <ul className="mt-1 space-y-1 text-xs" data-capacity-items="">
                                {p.items.map((i) => (
                                  <li key={i.id} className="flex gap-2">
                                    <span className="min-w-0 flex-1 break-words">{i.title ?? t(i.kind === 'shift' ? 'capacity.hiddenShift' : 'capacity.hiddenTask')} <span className="text-zinc-500">· {i.projectName}</span></span>
                                    <span className="tabular-nums">{hoursOf(i.minutes)}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </details>
                        </th>
                        {cols.map((c) => { const s = sumCol(p, c); return <td key={c.key} className="whitespace-nowrap px-2 py-2 text-right tabular-nums"><Cell planned={s.planned} available={s.available} /></td>; })}
                        <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums"><Cell planned={p.planned} available={p.available} /></td>
                        <td className="whitespace-nowrap px-2 py-2 text-right" data-capacity-remaining={p.remaining ?? 'unknown'}><Remaining p={p} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-xs text-zinc-500">{t('capacity.hint')}</p>
            {(d.open.noDue.length > 0 || d.open.noAssignee.length > 0) && (
              <div className="space-y-3" data-capacity-open="">
                <h3 className="text-sm font-semibold">{t('capacity.openTitle')}</h3>
                {([['noDue', d.open.noDue], ['noAssignee', d.open.noAssignee]] as const).filter(([, xs]) => xs.length).map(([k, xs]) => (
                  <div key={k}>
                    <p className="text-sm text-zinc-500">{t(k === 'noDue' ? 'capacity.noDue' : 'capacity.noAssignee')}</p>
                    <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
                      {xs.map((x) => (
                        <li key={x.id} className="flex gap-2 py-1" data-capacity-open-item={k}>
                          <span className="min-w-0 flex-1 break-words">{x.title ?? t('capacity.hiddenTask')} <span className="text-zinc-500">· {x.projectName}</span></span>
                          <span className="tabular-nums">{hoursOf(x.minutes)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Section>
  );
}

function Demand({ data, ws, team }: { data: CapacityDto; ws: string; team: string }) {
  const [open, setOpen] = useState(false);
  const [project, setProject] = useState('');
  const [role, setRole] = useState('');
  const [week, setWeek] = useState(data.from);
  const [span, setSpan] = useState(data.from === addDays(data.to, -6) ? 1 : 4);
  const [user, setUser] = useState('');
  const [hours, setHours] = useState('');
  const [confirm, setConfirm] = useState('');
  const [status, setStatus] = useState<'idle' | 'busy' | 'error' | 'saved'>('idle');
  const url = `/api/workspaces/${ws}/capacity/drafts`;
  const plans = useQuery({ queryKey: ['capacity', ws, 'drafts'], queryFn: () => api.get<DemandPlansDto>(url),
    enabled: open, gcTime: 0, retry: false, refetchInterval: open ? 30000 : false });
  const projects = plans.isError ? [] : plans.data?.projects ?? [];
  const drafts = plans.isError ? [] : plans.data?.drafts ?? [];
  const params = new URLSearchParams({ from: week, to: addDays(week, span * 7 - 1), ...(team ? { team } : {}) });
  const person = data.people.find(p => p.userId === user);
  const comparison = useQuery({
    queryKey: ['capacity', ws, params.toString()],
    queryFn: () => api.get<CapacityDto>(`/api/workspaces/${ws}/capacity?${params}`),
    enabled: open && !!person,
  });
  const minutes = Number(hours) * 60;
  const valid = minutes > 0 && minutes <= 10080 && minutes % 15 === 0;
  const selected = comparison.data?.people.find(p => p.userId === user);
  const weeks = person && selected && valid && !comparison.isError ? compareWeeks(selected.days, minutes) : [];
  const busy = status === 'busy';
  const canSave = valid && role.trim() && projects.some(p => p.id === project);
  async function change(id?: string) {
    if (busy) return;
    setStatus('busy');
    try {
      const opId = newOpId();
      const projectId = id ? drafts.find(d => d.id === id)?.projectId : project;
      if (!projectId) { setStatus('error'); return; }
      await outbox.enqueue({
        opId, projectId, kind: 'capacity.draft', method: id ? 'DELETE' : 'POST',
        url: id ? url + '/' + id : url,
        body: id ? { opId } : { opId, projectId, role: role.trim(), week, minutes },
      });
      setConfirm('');
      await plans.refetch();
      setStatus(id ? 'idle' : 'saved');
    } catch { setStatus('error'); }
  }
  return (
    <details className="rounded-lg border p-3" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">{t('capacity.demandTitle')}</summary>
      <form className="mt-3 grid gap-3" onSubmit={e => e.preventDefault()} onReset={() => {
        setWeek(data.from); setSpan(data.from === addDays(data.to, -6) ? 1 : 4);
        setHours(''); setUser(''); setRole(''); setProject(''); setConfirm(''); setStatus('idle');
      }}>
        <p className="text-sm">{t('capacity.demandHint')}</p>
        {plans.isError && <LoadError onRetry={() => void plans.refetch()} />}
        {drafts.length > 0 && <fieldset className="min-w-0">
          <legend>{t('capacity.demandSaved')}</legend>
          {drafts.map(d => <div key={d.id} className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className="min-h-11 break-all text-left underline" disabled={busy} onClick={() => {
              setProject(d.projectId); setRole(d.role); setWeek(d.alternative ?? d.week); setHours(String(d.minutes / 60));
              setUser(''); setConfirm(''); setStatus('idle');
            }}>{projects.find(p => p.id === d.projectId)?.name} · {d.role} · {d.week} · {hoursOf(d.minutes)}</button>
            {d.teamName && <span>{d.teamName}</span>}
            <RequestActions ws={ws} item={d} projectId={d.projectId} targets={plans.data?.targets ?? []} />
            {['private','withdrawn','declined','allocated'].includes(d.state) && <Button type="button" variant="ghost" disabled={busy} onClick={() => {
              if (confirm === d.id) void change(d.id);
              else setConfirm(d.id);
            }}>{t(confirm === d.id ? 'capacity.demandConfirm' : 'capacity.demandDelete')}</Button>}
          </div>)}
        </fieldset>}
        <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2" onChange={() => { setConfirm(''); if (!busy) setStatus('idle'); }}>
          {projects.length > 0 && <Field label={t('capacity.demandProject')}>
            <Select value={project} onChange={e => setProject(e.target.value)}>
              <option value="">—</option>
              {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>}
          {projects.length > 0 && <Field label={t('capacity.demandRole')}><Input value={role} onChange={e => setRole(e.target.value)} maxLength={80} /></Field>}
          <Field label={t('capacity.demandWeek')}><Input type="date" value={week} onChange={e => {
            if (e.target.value && e.target.value.length === 10) setWeek(monday(e.target.value));
          }} /></Field>
          <Field label={t('capacity.demandPerson')}>
            <Select data-demand-person="" value={person?.userId ?? ''} onChange={e => setUser(e.target.value)}>
              <option value="">{t('capacity.demandNobody')}</option>
              {data.people.map(p => <option key={p.userId} value={p.userId}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label={t('capacity.demandHours')}><Input type="number" min="0.25" max="168" step="0.25" value={hours} onChange={e => setHours(e.target.value)} /></Field>
        </fieldset>
        {open && valid && projects.some(p => p.id === project) &&
          <Forecast key={project} ws={ws} projectId={project} personId={person?.userId ?? null} week={week} weeks={span} minutes={minutes} />}
        <div aria-live="polite">
          {hours && !valid && t('capacity.demandInvalid')}
          {person && comparison.isLoading && <ViewSkeleton kind="table" />}
          {person && comparison.isError && <LoadError onRetry={() => void comparison.refetch()} />}
          {weeks.map(w => <p key={w.day}>
            {weekLabel(w.day)} · {t('capacity.demandPlanned')} {hoursOf(w.planned)} · <strong>
              {w.remaining === null ? t('capacity.demandUnknown') : t(w.remaining < 0 ? 'capacity.overBy' : 'capacity.free', { h: hoursOf(Math.abs(w.remaining)) })}
            </strong>{w.conflict && ' · ' + t('capacity.demandConflict')}
          </p>)}
        </div>
        <div className="flex flex-wrap gap-2">
          {weeks.length === 1 && <Button type="button" onClick={() => setSpan(4)}>{t('capacity.demandCompare')}</Button>}
          {weeks.length === 4 && <Button type="button" onClick={() => setSpan(13)}>{t('capacity.demandQuarter')}</Button>}
          {projects.length > 0 && <Button type="button" disabled={!canSave || busy || status === 'saved'} onClick={() => void change()}>{t('capacity.demandSave')}</Button>}
          <Button type="reset" disabled={busy} variant="ghost">{t('capacity.demandClear')}</Button>
          {status === 'error' && <p role="alert">{t('capacity.demandError')}</p>}
          {status === 'saved' && <p role="status">{t('capacity.demandSuccess')}</p>}
        </div>
      </form>
    </details>
  );
}


function TeamSummary({ people, ws, teamId }: { people: CapacityPersonDto[]; ws: string; teamId: string }) {
  const rows = people.map(person => ({
    person, conflicts: person.days.filter(day => day.available !== null && day.planned > day.available),
  })).sort((a, b) => b.conflicts.length - a.conflicts.length);
  const metrics = [
    [t('capacity.members'), people.length],
    [t('capacity.hours'), hoursOf(people.reduce((sum, p) => sum + p.planned, 0))],
    [t('capacity.overDays'), rows.reduce((sum, row) => sum + row.conflicts.length, 0)],
    [t('capacity.unknownPeople'), people.filter(p => p.available === null).length],
  ] as const;
  return (
    <section className="space-y-3" data-capacity-scope="led">
      <h2 className="text-lg font-semibold">{t('capacity.mine')}</h2>
      <p className="text-sm">{t('capacity.ledHint')}</p>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {metrics.map(([label, value]) => <div key={label} className="rounded-lg border p-3">
          <dt className="text-sm">{label}</dt><dd className="text-xl font-semibold">{value}</dd>
        </div>)}
      </dl>
      <TeamRequests people={people} ws={ws} teamId={teamId} />
      {rows.map(({ person, conflicts }) => (
        <details key={person.userId} className="rounded-lg border p-3" data-capacity-row={person.name}>
          <summary className="cursor-pointer break-words">
            <b>{person.name}</b>{!!person.reserved && <span> · {t('capacity.reserved')} {hoursOf(person.reserved)}</span>} · <Cell planned={person.planned} available={person.available} />
            {conflicts.length > 0 && <span className="block font-semibold text-red-700 dark:text-red-300">
              {conflicts.map(d => dayLabel(d.day)).join(', ')} · {t('capacity.overBy', { h: hoursOf(conflicts.reduce((sum, d) => sum + d.planned - d.available!, 0)) })}
            </span>}
          </summary>
          <ul>{person.days.map(day => <li key={day.day} className="flex flex-wrap justify-between gap-2 py-1">
            {dayLabel(day.day)} <Cell available={day.available} planned={day.planned} />
          </li>)}</ul>
        </details>
      ))}
    </section>
  );
}

function Forecast({ ws, ...input }: {
  ws: string; projectId: string; personId: string | null; week: string; weeks: number; minutes: number;
}) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['capacity', ws, 'forecast', input],
    queryFn: () => api.post<CapacityForecastDto>(`/api/workspaces/${ws}/capacity/forecast`, input),
    enabled: open, retry: false, gcTime: 0, refetchInterval: open ? 30000 : false,
  });
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
  return <details onToggle={e => setOpen(e.currentTarget.open)} data-demand-forecast="">
    <summary className="cursor-pointer py-2">{t('capacity.forecast')}</summary>
    {open && <div className="space-y-2 text-sm">
      <p>{t('capacity.forecastHint')}</p>
      {q.isError ? <LoadError onRetry={() => void q.refetch()} /> : !q.data ? <ViewSkeleton kind="table" /> :
        <ul aria-live="polite">{q.data.alternatives.map(({ week, estimate }) => (
          <li key={week}>{weekLabel(week)} · {estimate ? <>
            <b>{money.format(estimate.low / 100)}{estimate.low !== estimate.high && ' – ' + money.format(estimate.high / 100)}</b>
            {' · '}{estimate.basis === 'standard' ? t('capacity.standardRate') :
              estimate.basis === 'personal' ? t('capacity.personalRate') : t('capacity.mixedRate')}
          </> : t('capacity.unknownRate')}</li>
        ))}</ul>}
    </div>}
  </details>;
}
