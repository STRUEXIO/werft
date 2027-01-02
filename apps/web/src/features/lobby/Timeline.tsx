import { PortfolioReview } from './PortfolioReview.js';
import '../../i18n/deLazy.js';
import { useEffect, useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PortfolioRowDto, ProjectCardDto } from '@werft/contracts';
import { formatDue, t, today as todayLocal, locale, language } from '../../i18n/index.js';
import { usePortfolio } from '../../platform/queries.js';
import { Button } from '../../ui/ui.js';
import { barFor, lateReasons, pos, shortDay, windowFor, type Window } from './portfolio.js';
import { homeRoute } from '../project/home.js';

/**
 * Lobby timeline (P24): one bar per project (planned time or time span), milestones as a rhombus, today as a
 * line. On the mobile phone three months, otherwise six - never move horizontally, browse instead. Each rhombus
 * is a link to their task (keyboard, screen reader).
 */
/** Short month names of the active locale (German without trailing dot, as before) */
const MONTHS = language === 'de' ? ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'] : Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, i, 15))).replace(/\.$/, ''));


function useNarrow() {
  const q = '(max-width: 639px)';
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

export function Timeline({ workspaceId, projects }: { workspaceId: string; projects: ProjectCardDto[] }) {
  const q = usePortfolio(workspaceId, true);
  const narrow = useNarrow();
  const [offset, setOffset] = useState(0);
  const today = q.data?.today ?? todayLocal();
  const months = narrow ? 3 : 6;
  // On mobile from the current month (three months), otherwise from the previous month
  const w = useMemo(() => windowFor(today, months, offset + (narrow ? 1 : 0)), [today, months, offset, narrow]);
  const rows = useMemo(() => new Map((q.data?.items ?? []).map((r) => [r.projectId, r])), [q.data]);
  const todayPos = pos(w, today);
  const step = narrow ? 1 : 3;

  return (
    <section aria-label={t('portfolio.timeline')} className="space-y-3">
      <PortfolioReview workspaceId={workspaceId} projects={projects} />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={() => setOffset((o) => o - step)} aria-label={t('portfolio.earlier')}>
          <ChevronLeft className="size-4" aria-hidden />
        </Button>
        <Button variant="ghost" onClick={() => setOffset(0)} disabled={offset === 0}>
          {t('portfolio.today')}
        </Button>
        <Button variant="ghost" onClick={() => setOffset((o) => o + step)} aria-label={t('portfolio.later')}>
          <ChevronRight className="size-4" aria-hidden />
        </Button>
        <span className="text-sm text-zinc-500">{t('portfolio.span', { from: shortDay(w.from, true), to: shortDay(w.to, true) })}</span>
      </div>
      <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800">
        {/* Monthly head */}
        <div className="flex border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
          <div className="w-28 shrink-0 sm:w-44" />
          <div className="relative h-8 min-w-0 flex-1">
            {w.months.map((m) => (
              <span key={m.day} className="absolute top-0 h-full border-l border-zinc-200 pt-2 pl-1 dark:border-zinc-800" style={{ left: `${m.left}%` }}>
                {MONTHS[Number(m.day.slice(5, 7)) - 1]}
                {m.day.slice(5, 7) === '01' || m === w.months[0] ? ` ${m.day.slice(2, 4)}` : ''}
              </span>
            ))}
          </div>
        </div>
        <ul>
          {projects.map((p) => (
            <TimelineRow key={p.id} project={p} row={rows.get(p.id)} w={w} today={today} todayPos={todayPos} />
          ))}
        </ul>
      </div>
      <p className="text-xs text-zinc-500">{t('portfolio.legend')}</p>
    </section>
  );
}

function TimelineRow({ project: p, row, w, today, todayPos }: { project: ProjectCardDto; row: PortfolioRowDto | undefined; w: Window; today: string; todayPos: number | null }) {
  const bar = barFor(p, row, w);
  const late = lateReasons(p, today).length > 0;
  const color = p.color ?? 'var(--color-accent)';
  const milestones = (row?.milestones ?? []).map((m) => ({ ...m, left: pos(w, m.dueDate) })).filter((m) => m.left !== null);
  return (
    <li className="flex min-h-14 border-b border-zinc-100 last:border-b-0 dark:border-zinc-900">
      <div className="flex w-28 shrink-0 items-center gap-2 px-2 sm:w-44 sm:px-3">
        <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />
        <Link to={homeRoute(p)} params={{ projectId: p.id }} className="min-w-0 flex-1 truncate text-sm font-medium hover:underline">
          {p.name}
        </Link>
      </div>
      <div className="relative min-w-0 flex-1">
        {w.months.map((m) => (
          <span key={m.day} aria-hidden className="absolute inset-y-0 border-l border-zinc-100 dark:border-zinc-900" style={{ left: `${m.left}%` }} />
        ))}
        {todayPos !== null && <span aria-hidden className="absolute inset-y-0 z-10 w-px bg-[var(--color-accent)]" style={{ left: `${todayPos}%` }} />}
        {bar === null ? (
          <span className="absolute inset-y-0 left-2 flex items-center text-xs text-zinc-400">{t('portfolio.noDates')}</span>
        ) : bar.width === 0 ? (
          <span className="absolute inset-y-0 left-2 flex items-center text-xs text-zinc-400">{t('portfolio.outside', { span: `${shortDay(bar.start, true)} – ${shortDay(bar.end, true)}` })}</span>
        ) : (
          <span
            title={`${shortDay(bar.start, true)} – ${shortDay(bar.end, true)}${bar.derived ? ` (${t('portfolio.derived')})` : ''}`}
            className={`absolute top-1/2 h-3 -translate-y-1/2 ${bar.clipStart ? '' : 'rounded-l-full'} ${bar.clipEnd ? '' : 'rounded-r-full'} ${late ? 'ring-2 ring-red-500' : ''}`}
            style={{ left: `${bar.left}%`, width: `${bar.width}%`, background: color, opacity: bar.derived ? 0.45 : p.phase === 'planned' ? 0.6 : 0.9 }}
          />
        )}
        {milestones.map((m) => {
          const overdue = !m.done && m.dueDate < today;
          const state = m.done ? t('portfolio.milestoneDone') : overdue ? t('portfolio.milestoneLate') : '';
          return (
            <Link
              key={m.id}
              to="/p/$projectId"
              params={{ projectId: p.id }}
              search={{ aufgabe: m.id }}
              aria-label={t('portfolio.milestone', { title: m.title, when: formatDue(m.dueDate), state })}
              title={`${m.title} · ${shortDay(m.dueDate)}`}
              className="absolute top-1/2 z-20 grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-md hover:bg-zinc-100 focus-visible:outline-2 dark:hover:bg-zinc-800"
              style={{ left: `${m.left}%` }}
            >
              <span
                aria-hidden
                className={`block size-3 rotate-45 border-2 ${overdue ? 'border-red-600 bg-red-500' : m.done ? 'border-zinc-500 bg-zinc-400' : 'border-zinc-900 bg-white dark:border-zinc-100 dark:bg-zinc-900'}`}
              />
            </Link>
          );
        })}
      </div>
    </li>
  );
}
