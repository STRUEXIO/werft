import '../../i18n/deLazy.js';
import { copyText } from '../../platform/clipboard.js';
import { lazy, Suspense, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ProjectCardDto, ReportDto } from '@werft/contracts';
import { locale, t } from '../../i18n/index.js';
import { addDays } from '@werft/domain';
import { useMe } from '../../platform/queries.js';
import { api } from '../../platform/api.js';
import { Button, Select } from '../../ui/ui.js';

const ReportSheet = lazy(() => import('../reports/ReportSheet.js').then(m => ({ default: m.ReportSheet })));
const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });

type Preference = { id: string; week: number };

function readPreference(key: string): Preference | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof value?.id === 'string' && [0, 1, 2, 3, 4].includes(value.week)) return value;
  } catch { /* Storage is optional. */ }
  return null;
}

export function PortfolioReview({ projects, workspaceId }: { projects: ProjectCardDto[]; workspaceId: string }) {
  const account = useMe().data?.user.id;
  if (!account) return null;
  const storageKey = 'werft.portfolio.review.' + JSON.stringify([account, workspaceId]);
  return <Selection workspaceId={workspaceId} key={storageKey} storageKey={storageKey} projects={projects} />;
}

function Selection({ projects, storageKey, workspaceId }: { workspaceId: string; projects: ProjectCardDto[]; storageKey: string }) {
  const [saved, setSaved] = useState(() => readPreference(storageKey));
  const [id, setId] = useState(saved?.id ?? '');
  const [week, setWeek] = useState(saved?.week ?? 0);
  const [failed, setFailed] = useState(false);
  const save = (next: Preference | null) => {
    try {
      if (next) localStorage.setItem(storageKey, JSON.stringify(next));
      else localStorage.removeItem(storageKey);
      setSaved(next);
      setFailed(false);
    } catch { setFailed(true); }
  };
  const led = projects.filter(p => p.role === 'lead');
  if (!led.length) return null;
  const project = led.find(p => p.id === id);
  return <div data-portfolio-review="" className="min-w-0 space-y-2">
    <Select aria-label={t('portfolio.review')} className="max-w-full" value={project?.id ?? ''} onChange={e => { setId(e.target.value); setWeek(saved?.id === e.target.value ? saved.week : 0); }}>
      <option value="">{t('portfolio.review')}</option>
      {led.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </Select>
    {project && <Review key={project.id} projectId={project.id} week={week} setWeek={setWeek} />}
    {project && <ShareFilter key={id + week} workspaceId={workspaceId} projectId={id} week={week} />}
    {project && (saved?.id !== id || saved.week !== week) &&
      <Button variant="ghost" onClick={() => save({ id, week })}>{t('portfolio.remember')}</Button>}
    {saved && <Button variant="ghost" onClick={() => save(null)}>{t('portfolio.forget')}</Button>}
    {failed && <p role="alert">{t('portfolio.storageError')}</p>}
  </div>;
}

function ShareFilter({ workspaceId, projectId, week }: { workspaceId: string; projectId: string; week: number }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const url = new URL('/', window.location.origin);
  url.searchParams.set('w', workspaceId);
  url.searchParams.set('portfolio', projectId + '.' + week);
  return <>
    <Button variant="ghost" onClick={async () => setCopied(await copyText(url.href))}>{t('portfolio.copy')}</Button>
    {copied !== null && <p role="status">{t('portfolio.scope')}</p>}
    {copied === false && <input readOnly className="w-full" aria-label={t('portfolio.copy')} value={url.href} onFocus={e => e.currentTarget.select()} />}
    {copied && <span role="status">{t('save.copied')}</span>}
  </>;
}

export function SharedReview({ projects, value, workspaceId }: { projects: ProjectCardDto[]; value: string; workspaceId: string }) {
  const match = /^([a-f0-9-]{36})\.([0-4])$/i.exec(value);
  const project = match && projects.find(p => p.id === match[1] && p.role === 'lead' && p.phase !== 'done');
  return <section className="space-y-2" data-shared-review="">
    <Link to="/" search={{ w: workspaceId }} className="underline">{t('lobby.title')}</Link>
    {project ? <>
      <h2 className="font-semibold break-words">{project.name}</h2>
      <SharedResult key={value} projectId={project.id} initialWeek={Number(match[2])} />
    </> : <p role="alert">{t('portfolio.denied')}</p>}
  </section>;
}

function SharedResult({ projectId, initialWeek }: { projectId: string; initialWeek: number }) {
  const [week, setWeek] = useState(initialWeek);
  return <Review projectId={projectId} week={week} setWeek={setWeek} />;
}

function Review({ projectId, week, setWeek }: { projectId: string; week: number; setWeek: (week: number) => void }) {
  const [open, setOpen] = useState(false);
  const report = useQuery({
    queryKey: ['p', projectId, 'report', 'portfolio'],
    refetchOnMount: 'always', retry: false, gcTime: 0,
    queryFn: () => api.get<ReportDto>(`/api/projects/${projectId}/report`),
  });
  const r = report.data;
  if (report.isError || report.isPaused || r?.guestView) return <p role="alert">{t('portfolio.unavailable')}</p>;
  if (report.isFetching || !r) return <p role="status">{t('schedule.checking')}</p>;
  const warning = r.capacityWarning;
  const weeks = r.capacityFrom ? [0, 7, 14, 21].map(offset => addDays(r.capacityFrom!, offset)) : [];
  const from = weeks[week - 1];
  const to = from && addDays(from, 6);
  const first = warning?.conflicts.find(c => !from || !to || (c.day >= from && c.day <= to));
  const budget = r.budget;
  return <div className="space-y-2 rounded-xl border border-zinc-200 p-3 text-sm break-words dark:border-zinc-800">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <time dateTime={r.generatedAt}>{t('portfolio.asOf', { date: new Date(r.generatedAt).toLocaleString(locale) })}</time>
      <Button variant="ghost" onClick={() => void report.refetch()}>{t('portfolio.refresh')}</Button>
    </div>
    {weeks.length > 0 && <label className="flex flex-wrap items-center gap-2">
      {t('portfolio.period')}
      <Select className="max-w-full" value={week} onChange={event => setWeek(Number(event.target.value))}>
        <option value={0}>{t('portfolio.fourWeeks')}</option>
        {weeks.map((start, i) => <option key={start} value={i + 1}>{start} – {addDays(start, 6)}</option>)}
      </Select>
    </label>}
    <dl className="grid gap-3 md:grid-cols-3">
      <div>
        <dt className="font-medium">{t('portfolio.deadlines')}</dt>
        <dd><button className="min-h-9 text-left underline" onClick={() => setOpen(true)}>
          {r.tasks.overdue} {t('report.allOverdue')}
        </button></dd>
      </div>
      <div>
        <dt className="font-medium">{t('report.overload')}</dt>
        <dd>{warning && first ? <Link className="underline" to="/zeiten" search={{ ansicht: 'auslastung', arbeitsgruppe: warning.workspaceId, plantag: first.day }}>
          {first.day} · {first.name} · {t('capacity.overBy', { h: (first.minutes / 60).toLocaleString(locale, { maximumFractionDigits: 2 }) + ' h' })}
        </Link> : t('portfolio.noWarning')}</dd>
        {first?.alternativeDay && warning && <dd className="mt-1 text-xs">
          <Link className="underline" to="/zeiten" search={{ ansicht: 'auslastung', arbeitsgruppe: warning.workspaceId, plantag: first.alternativeDay }}>
            {t('portfolio.alternative', { day: first.alternativeDay })}
          </Link>
          <p>{t('portfolio.checkDates')}</p>
        </dd>}
        {!from && <dd className="text-xs">{t('report.overloadHint')}</dd>}
      </div>
      <div>
        <dt className="font-medium">{t('report.budget')}</dt>
        <dd>{budget ? <Link to="/p/$projectId/budget" params={{ projectId }} className="underline">
          {t('portfolio.balance', { available: euro.format(budget.availableCents / 100), plan: euro.format(budget.planCents / 100) })}
        </Link> : t('portfolio.unavailable')}</dd>
        {budget && <dd className="text-xs">{t('budget.actual')} {euro.format(budget.actualCents / 100)} · {t('budget.open')} {euro.format(budget.openCommittedCents / 100)}</dd>}
        {budget && r.pendingTime && <dd className="mt-1 text-xs">
          {t('report.pendingTime')} · {euro.format(r.pendingTime.deltaCents / 100)}
          <p>{t('report.afterTime')} · {euro.format((budget.availableCents - r.pendingTime.deltaCents) / 100)}</p>
          {r.pendingTime.unratedMinutes > 0 && <p>{t('report.unratedTime', { hours: (r.pendingTime.unratedMinutes / 60).toLocaleString(locale, { maximumFractionDigits: 2 }) })}</p>}
        </dd>}
      </div>
    </dl>
    <Button onClick={() => setOpen(true)}>{t('report.title')}</Button>
    {open && <Suspense fallback={null}><ReportSheet projectId={projectId} onClose={() => setOpen(false)} /></Suspense>}
  </div>;
}
