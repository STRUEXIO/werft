import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, Link } from '@tanstack/react-router';
import { BarChart3, ArrowUpRight, TriangleAlert, FlaskConical, Lightbulb, Quote, NotebookPen, Mail, Users, Phone, Gavel, CircleAlert, ArrowRight, Plus } from 'lucide-react';
import type { AreaDto, ProjectSnapshotDto, ProjectStatisticsDto, ViewFilters } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { JournalLinks } from '../journal/JournalLinks.js';
import { Avatar } from './Pickers.js';
import { useRights } from '../../platform/rights.js';
import { nameOr } from '../../platform/names.js';
import { t, today, formatDue, type MessageKey, locale } from '../../i18n/index.js';
import { Button, Select } from '../../ui/ui.js';
import { ACCENT_FROM, ACCENT_TO, Bar, BurnUp, Meter, Num, burnUpFrom } from '../../ui/charts.js';
import { InsightFrame } from '../../ui/Insights.js';
import { useInsightStyle } from '../../platform/insightStyle.js';
import { LoadError, Loading, SkeletonBar, CardsSkeleton } from '../../ui/Skeleton.js';
import { setAreaFilter, areaMatcher, type AreaFilter } from '../areas/areaActions.js';
import { AreaOriginChip } from '../areas/areaOrigin.js';
import { useJournal } from '../journal/journalQueries.js';
import { requestView } from './viewRequest.js';
import { BUILTIN } from './savedViews.js';
import { useTaskContacts } from './taskContacts.js';

export function OverviewStatistics({ snapshot, area, areas = [] }: { snapshot: ProjectSnapshotDto; area: AreaFilter; areas?: AreaDto[] }) {
  const pid = snapshot.project.id, navigate = useNavigate();
  const look = useInsightStyle();
  const [dimension, setDimension] = useState<'status' | 'areas' | 'assignees' | 'contacts'>('status');
  // ADR 0227: Distribution by participant (contacts without an account) – from the same query as line reference and filter
  const involved = useTaskContacts(pid);
  const [contactRole, setContactRole] = useState('');
  const day = today();
  const q = useQuery({ queryKey: ['p', pid, 'statistics', day, area], queryFn: () => api.get<ProjectStatisticsDto>(`/api/projects/${pid}/statistics?today=${day}&area=${area}`) });
  const d = q.data;
  const open = (filters: ViewFilters, areaId?: string | null) => {
    if (areaId !== undefined) setAreaFilter(pid, areaId ?? 'allgemein');
    requestView(pid, BUILTIN.all, filters);
    void navigate({ to: '/p/$projectId', params: { projectId: pid }, search: { ansicht: 'tabelle' } });
  };
  if (q.isError) return <LoadError onRetry={() => void q.refetch()} />;
  if (!d) return <Loading className="work-surface space-y-4"><SkeletonBar className="mb-4 h-5 w-40" /><div className="mb-4 grid grid-cols-3 gap-2">{[0, 1, 2].map(i => <SkeletonBar key={i} className="h-20 w-full rounded-xl" />)}</div><CardsSkeleton cards={2} lines={4} /></Loading>;
  if (!d.total) return null;
  const matchArea = areaMatcher(areas, area);
  const openInvolved = involved.items.filter((c) => !c.done && matchArea(c.areaId) && (!contactRole || c.roles.some((r) => r.toLocaleLowerCase(locale) === contactRole.toLocaleLowerCase(locale))));
  const contactRows = [...openInvolved.reduce((m, c) => m.set(c.contactId, { id: c.contactId, title: c.name, count: (m.get(c.contactId)?.count ?? 0) + 1 }), new Map<string, { id: string; title: string; count: number }>()).values()].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title, locale));
  const roles = [...new Map(involved.items.flatMap((c) => c.roles).map((r) => [r.toLocaleLowerCase(locale), r])).values()].sort((a, b) => a.localeCompare(b, locale));
  const withContacts = involved.allowed && involved.items.length > 0;
  const shown = dimension === 'contacts' && !withContacts ? 'status' : dimension;
  const rows: { id: string | null; title: string; color?: string | null; count: number }[] = shown === 'contacts' ? contactRows : d[shown]; const max = Math.max(1, ...rows.map(x => x.count));
  const openRow = (x: { id: string | null }) => open(shown === 'status' ? { status: x.id!, done: false } : shown === 'assignees' ? { assignee: x.id ?? 'none', done: false } : shown === 'contacts' ? { contact: x.id!, ...(contactRole ? { role: contactRole } : {}), done: false } : { done: false }, shown === 'areas' ? x.id : undefined);
  // ADR 0245: burn-up instead of daily bars – the gap between total and done is the open work
  const burn = burnUpFrom(d.trend, d.total, d.done);
  const week = (d.week ?? []).filter(x => x.due + x.overdue > 0), weekMax = Math.max(1, ...week.map(x => x.due + x.overdue));
  const behind = [...week].sort((a, b) => b.overdue - a.overdue)[0];
  // ADR 0249: same look as the insight strips in the tools (organisation's choice: dark, plain or tinted)
  return <InsightFrame look={look} className="space-y-6" aria-label={t('stats.title')} data-insights="overview" data-overview-statistics="">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="flex items-center gap-2 text-sm font-semibold"><BarChart3 className="size-4 text-[var(--color-accent-text)]" />{t('stats.title')}</h2><p className="text-xs text-zinc-500">{t('stats.scope')}</p></div>
    <div className="grid grid-cols-3 gap-2">{([{ key: 'open', label: t('stats.open'), n: d.open, filter: { done: false } }, { key: 'done', label: t('stats.done'), n: d.done, filter: null }, { key: 'overdue', label: t('stats.overdue'), n: d.overdue, filter: { done: false, due: 'overdue' } }] as const).map(x => {
      const content = <><Num value={x.n} className={`block text-2xl font-semibold sm:text-3xl ${x.key === 'overdue' && x.n > 0 ? 'text-red-700 dark:text-red-400' : ''}`} /><span className="mt-1 flex flex-wrap items-center gap-1 text-xs text-zinc-500">{x.label}{x.filter && <ArrowUpRight className="size-3" />}</span>{x.key === 'done' && <Bar value={d.done} max={d.total} className="mt-2" height="h-1.5" />}</>;
      return x.filter ? <button key={x.key} type="button" onClick={() => open(x.filter!)} className="rounded-xl bg-zinc-50 p-3 text-left hover:bg-zinc-100 dark:bg-zinc-800 dark:hover:bg-zinc-700" data-stats-tile={x.key}>{content}</button> : <div key={x.key} className="rounded-xl bg-zinc-50 p-3 text-left dark:bg-zinc-800" data-stats-tile={x.key}>{content}</div>;
    })}</div>
    <div className="grid gap-6 lg:grid-cols-2"><div><div className="mb-3 flex flex-wrap items-center gap-2"><h3 className="min-w-0 flex-1 text-sm font-medium">{t('stats.distribution')}</h3><Select aria-label={t('stats.groupBy')} value={shown} onChange={e => setDimension(e.target.value as typeof dimension)}><option value="status">{t('stats.status')}</option><option value="areas">{t('stats.areas')}</option><option value="assignees">{t('stats.assignees')}</option>{withContacts && <option value="contacts">{t('stats.contacts')}</option>}</Select>{shown === 'contacts' && roles.length > 1 && <Select aria-label={t('stats.contactRole')} value={contactRole} onChange={e => setContactRole(e.target.value)} data-stats-contact-role=""><option value="">{t('contacts.anyRole')}</option>{roles.map(r => <option key={r} value={r}>{r}</option>)}</Select>}</div>
      {/* status is a true partition of the open tasks – one stacked bar; areas/assignees overlap, so only rows */}
      {shown === 'status' && rows.length > 1 && <Meter className="mb-3" height="h-3" parts={rows.map((x, i) => ({ key: x.id ?? 'none', value: x.count, color: x.color || STATUS_FALLBACK[i % STATUS_FALLBACK.length]!, label: `${x.title}: ${x.count}` }))} label={rows.map(x => `${x.title}: ${x.count}`).join(', ')} onPart={(id) => openRow({ id })} />}
      <div className="max-h-64 overflow-y-auto space-y-1">{rows.map((x, i) => <button key={x.id ?? 'none'} type="button" className="block min-h-11 w-full rounded-lg p-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800" onClick={() => openRow(x)} data-stats-row={x.id ?? 'none'}><span className="mb-1 flex items-center justify-between gap-3 text-sm"><span className="flex min-w-0 items-center gap-2"><span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: x.color || (shown === 'status' ? STATUS_FALLBACK[i % STATUS_FALLBACK.length] : 'var(--color-accent)') }} /><span className="truncate">{x.title}</span></span><span className="font-medium tabular-nums">{x.count}</span></span><span className="block h-1.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800"><span className="chart-grow block h-full rounded-full" style={{ width: `${x.count / max * 100}%`, backgroundColor: x.color ? x.color : shown === 'status' ? STATUS_FALLBACK[i % STATUS_FALLBACK.length] : 'var(--color-accent)' }} /></span></button>)}</div>{shown === 'assignees' && <p className="mt-2 text-xs text-zinc-500">{t('stats.assigneeHint')}</p>}{shown === 'contacts' && <p className="mt-2 text-xs text-zinc-500">{t('stats.contactHint')}</p>}{shown === 'areas' && <p className="mt-2 text-xs text-zinc-500">{t('stats.areaHint')}</p>}</div>
      <div><h3 className="mb-1 text-sm font-medium">{t('stats.trend')}</h3><p className="mb-3 text-xs text-zinc-500">{t('stats.burnHint')}</p>
        <div className="relative"><BurnUp points={burn} label={t('stats.burnAlt', { total: burn.at(-1)?.scope ?? 0, done: burn.at(-1)?.done ?? 0, created: d.trend.reduce((n, x) => n + x.created, 0), completed: d.trend.reduce((n, x) => n + x.completed, 0) })} /></div>
        <div className="mt-2 flex justify-between text-xs text-zinc-500"><span>{formatDue(d.trend[0]!.day)}</span><span>{formatDue(day)}</span></div>
        <div className="mt-3 flex flex-wrap gap-4 text-xs"><span className="flex items-center gap-2"><span className="h-0.5 w-4 rounded bg-zinc-400" />{t('stats.scopeLine')}</span><span className="flex items-center gap-2"><span className="h-1 w-4 rounded bg-[var(--color-accent)]" />{t('stats.doneLine')}</span><span className="text-zinc-500">{t('stats.burnDelta', { created: d.trend.reduce((n, x) => n + x.created, 0), completed: d.trend.reduce((n, x) => n + x.completed, 0) })}</span></div>
        <details className="mt-3 text-xs text-zinc-500"><summary className="min-h-11 cursor-pointer py-3">{t('stats.values')}</summary><table className="w-full text-left"><thead><tr><th>{t('journal.date')}</th><th>{t('stats.created')}</th><th>{t('stats.completed')}</th></tr></thead><tbody>{d.trend.map(x => <tr key={x.day}><td className="py-1">{formatDue(x.day)}</td><td>{x.created}</td><td>{x.completed}</td></tr>)}</tbody></table></details></div>
    </div>
    {week.length > 0 && <div data-stats-week=""><div className="mb-1 flex flex-wrap items-baseline justify-between gap-2"><h3 className="text-sm font-medium">{t('stats.week')}</h3><span className="flex items-center gap-3 text-xs text-zinc-500"><span className="flex items-center gap-1"><span className="size-2 rounded-full" style={{ background: ACCENT_TO }} />{t('stats.weekDue')}</span><span className="flex items-center gap-1"><span className="size-2 rounded-full bg-red-600" />{t('stats.overdue')}</span></span></div><p className="mb-3 text-xs text-zinc-500">{t('stats.weekHint')}</p>
      <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2">{week.map(x => <li key={x.id}><button type="button" onClick={() => open({ assignee: x.id, done: false, due: x.overdue && !x.due ? 'overdue' : 'week' })} className="grid min-h-11 w-full grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 rounded-lg px-2 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800" data-stats-week-row={x.id}><span className="truncate">{x.title}</span><Meter parts={[{ key: 'overdue', value: x.overdue, color: 'linear-gradient(90deg,#dc2626,#f87171)', label: t('stats.overdue') }, { key: 'due', value: x.due, color: `linear-gradient(90deg, ${ACCENT_FROM}, ${ACCENT_TO})`, label: t('stats.weekDue') }]} max={weekMax} label={t('stats.weekRow', { name: x.title, due: x.due, overdue: x.overdue })} height="h-2" /><span className="whitespace-nowrap text-right text-xs tabular-nums text-zinc-600 dark:text-zinc-400">{x.due}{x.overdue > 0 && <span className="font-semibold text-red-700 dark:text-red-400"> +{x.overdue}</span>}</span></button></li>)}</ul>
      {behind && behind.overdue > 0 && <p className="mt-2 flex items-center gap-1 text-xs font-semibold text-red-700 dark:text-red-400" data-stats-behind=""><TriangleAlert className="size-3.5" aria-hidden />{t('stats.behind', { name: behind.title, n: behind.overdue })}</p>}
    </div>}
  </InsightFrame>;
}
/** Neutral, distinguishable fallbacks for statuses without own colour. */
const STATUS_FALLBACK = ['#a1a1aa', ACCENT_TO, ACCENT_FROM, '#0d9488', '#6366f1', '#d97706'];
export function OverviewJournal({ snapshot, areas, area }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; area: AreaFilter }) {
  const enabled = snapshot.project.tools.includes('journal'), rights = useRights();
  const q = useJournal(snapshot.project.id, false, enabled, { area }), match = areaMatcher(areas, area);
  const names = new Map(snapshot.members.map(m => [m.userId, m.name]));
  if (!enabled) return null;
  const items = q.items.filter(x => match(x.areaId)).slice(0, 4), pid = snapshot.project.id;
  const icons = { test: FlaskConical, insight: Lightbulb, quote: Quote, update: NotebookPen, email: Mail, meeting: Users, call: Phone, decision: Gavel, issue: CircleAlert };
  return <section className="overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900" aria-label={t('tools.journal')} data-overview-journal="">
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 p-4 sm:px-6 dark:border-zinc-700" data-block-head=""><div className="flex min-w-0 items-start gap-3" data-block-title=""><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300"><NotebookPen className="size-5" /></span><div><h2 className="text-base font-semibold">{t('journal.latest')}</h2><p className="mt-1 text-xs text-zinc-500">{t('journal.latestHint')}</p></div></div><div className="flex flex-wrap gap-2">{rights.edit && !rights.guest && <Link to="/p/$projectId/journal" params={{ projectId: pid }} search={{ neu: '1' }} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm hover:bg-zinc-200 dark:hover:bg-zinc-800"><Plus className="size-4" />{t('journal.new')}</Link>}<Link to="/p/$projectId/journal" params={{ projectId: pid }} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)]">{t('journal.showAll')}<ArrowRight className="size-4" /></Link></div></div>
    <div className="p-4 sm:p-6" data-block-body="">{q.isError ? <LoadError onRetry={() => void q.refetch()} /> : q.isPending ? <Loading><CardsSkeleton cards={1} lines={3} /></Loading> : !items.length ? <p className="py-3 text-sm text-zinc-500">{t('journal.emptyHint')}</p> : <ol className="space-y-4">{items.map(x => { const Icon = icons[x.kind], name = x.aiPeriod ? t('aiJournal.author') : nameOr(names, x.authorId); return <li key={x.id} className="relative flex gap-3" data-overview-journal-entry={x.id}><div className="flex w-9 shrink-0 flex-col items-center"><span className="z-10 grid size-9 place-items-center rounded-full border border-teal-200 bg-white text-teal-700 dark:border-teal-900 dark:bg-zinc-900 dark:text-teal-300"><Icon className="size-4" /></span><span className="-mb-4 mt-1 w-px flex-1 bg-zinc-200 dark:bg-zinc-700" /></div><article className="min-w-0 flex-1 rounded-xl border border-zinc-200 bg-white p-3 sm:p-4 dark:border-zinc-700 dark:bg-zinc-800"><div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500"><time dateTime={x.occurredOn}>{formatDue(x.occurredOn)}</time><span>·</span><span className="font-medium text-teal-700 dark:text-teal-300">{t(`journal.kind.${x.kind}` as MessageKey)}</span>{x.areaId && area === 'alle' && <span className="truncate">· {areas.find(a => a.id === x.areaId)?.name}</span>}<AreaOriginChip areaId={x.areaId} className="max-w-40" /></div><Link to="/p/$projectId/journal" params={{ projectId: pid }} search={{ eintrag: x.id }} className="block min-h-11 rounded-md py-1 hover:text-[var(--color-accent-text)]"><h3 className="break-words text-sm font-semibold">{x.title}</h3>{x.body && <p className="mt-1 line-clamp-2 break-words text-sm leading-relaxed text-zinc-500">{x.body.replace(/<@([^>]+)>/g, (_, id: string) => nameOr(names, id))}</p>}</Link><div className="mt-2 flex items-center gap-2 text-xs text-zinc-500"><Avatar name={name} image={snapshot.members.find(m => m.userId === x.authorId)?.image} />{name}</div>{!!x.links?.length && <div className="mt-3 border-t border-zinc-100 pt-2 dark:border-zinc-700"><JournalLinks projectId={pid} items={x.links} withOrigin /></div>}</article></li>; })}</ol>}</div>
  </section>;
}
