import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearch } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CapacityDto, CapacityPersonDto } from '@werft/contracts';
import { addDays, todayIn } from '@werft/domain';
import { locale, t } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { useMe } from '../../platform/queries.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { Button, Field, Notice, Select } from '../../ui/ui.js';
import { EmptyState, Section } from '../../ui/Tool.js';

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const weekday = (d: string) => (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7;
const monday = (d: string) => addDays(d, -weekday(d));
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'numeric' });
const weekLabel = (d: string) => t('capacity.weekCol', { date: new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'numeric' }) });
export const hoursOf = (m: number) => `${(m / 60).toLocaleString(locale, { maximumFractionDigits: 1 })} h`;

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
  const [teamId, setTeamId] = useState('');
  const to = addDays(from, span * 7 - 1);
  const params = new URLSearchParams({ from, to, ...(teamId ? { team: teamId } : {}) });
  const q = useQuery({ queryKey: ['capacity', ws, params.toString()], queryFn: () => api.get<CapacityDto>(`/api/workspaces/${ws}/capacity?${params}`), enabled: !!ws });
  const d = q.data;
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
            <Field label={t('times.workspace')}><Select value={ws} onChange={(e) => { setWs(e.target.value); setTeamId(''); }}>{workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>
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
          <>
            <p className="text-sm text-zinc-500" data-capacity-scope={d.scope}>{t(d.scope === 'team' ? 'capacity.scopeTeam' : 'capacity.scopeSelf')}</p>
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
                            {p.items.length === 0 ? <p className="mt-1 text-xs text-zinc-500">{t('capacity.nothingPlanned')}</p> : (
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
