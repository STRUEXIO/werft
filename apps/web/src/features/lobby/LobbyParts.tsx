import { useState } from 'react';
import { WorkspaceMark } from '../workspace/WorkspaceMark.js';
import * as DM from '@radix-ui/react-dropdown-menu';
import { Link } from '@tanstack/react-router';
import { Activity, AlertTriangle, Check, ChevronDown, Diamond, FolderInput, Star } from 'lucide-react';
import type { ProjectCardDto, WorkspaceDto } from '@werft/contracts';
import { daysBetween } from '@werft/domain';
import { formatDue, t, type MessageKey } from '../../i18n/index.js';
import { useLively } from '../../platform/display.js';
import { Ring, TimeProgress } from '../../ui/charts.js';
import { Avatar } from '../project/Pickers.js';
import { homeRoute } from '../project/home.js';
import { attentionOf, lateReasons, shortDay, type AttentionReason } from './portfolio.js';

/* ADR 0248: the lobby directs attention – what needs you first, then the projects as distinct cards. */

/** Workspace switcher: a styled menu instead of the browser's plain list */
export function WorkspaceSwitcher({ list, current, onPick }: { list: WorkspaceDto[]; current: WorkspaceDto | undefined; onPick: (id: string) => void }) {
  if (!current) return null;
  if (list.length < 2) {
    return (
      <span className="flex min-w-0 max-w-full items-center gap-2 border-l border-zinc-200 pl-3 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
        <WorkspaceMark workspaceId={current.id} size="size-6" />
        <span className="min-w-0 truncate">{current.name}</span>
      </span>
    );
  }
  return (
    <DM.Root modal={false}>
      <DM.Trigger
        aria-label={t('lobby.workspaces')}
        className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-2 rounded-xl border border-zinc-200 bg-white py-1 pr-3 pl-1 text-sm font-medium shadow-sm hover:border-zinc-300 data-[state=open]:border-[var(--color-accent)] dark:border-zinc-700 dark:bg-zinc-900"
        data-ws-switcher=""
      >
        <WorkspaceMark workspaceId={current.id} />
        <span className="min-w-0 max-w-48 truncate">{current.name}</span>
        <ChevronDown className="size-4 text-zinc-500" aria-hidden />
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="start" sideOffset={6} className="menu-pop z-50 min-w-64 max-w-[calc(100vw-1rem)] rounded-xl border border-zinc-200 bg-white p-1 text-sm shadow-lg dark:border-zinc-800 dark:bg-zinc-900">
          <DM.Label className="px-3 pt-2 pb-1 text-xs font-medium text-zinc-500">{t('lobby.workspaces')}</DM.Label>
          {list.map((w) => (
            <DM.Item
              key={w.id}
              onSelect={() => onPick(w.id)}
              className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-2 outline-none data-[highlighted]:bg-zinc-100 dark:data-[highlighted]:bg-zinc-800"
              data-ws-option={w.id}
            >
              <WorkspaceMark workspaceId={w.id} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{w.name}</span>
                <span className="block text-xs text-zinc-500">{t(`lobby.role.${w.role ?? 'member'}` as MessageKey)}</span>
              </span>
              {w.id === current.id && <Check className="size-4 text-[var(--color-accent-text)]" aria-label={t('lobby.currentWs')} />}
            </DM.Item>
          ))}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

/** Greeting with one sentence about the projects (lively style) */
export function LobbyGreeting({ name, projects, today, onCover = false, line }: { name: string; projects: ProjectCardDto[]; today: string; onCover?: boolean; /** ADR 0332: personal sentence (AI) instead of short balance */ line?: string }) {
  const lively = useLively();
  if (!lively && !line) return null;
  const h = new Date().getHours();
  const first = name.split(/\s+/)[0] ?? name;
  const need = projects.filter((p) => attentionOf(p, today)).length;
  const running = projects.filter((p) => p.phase === 'active').length;
  return (
    <p className={onCover ? "text-sm text-white/85" : "text-sm text-zinc-600 dark:text-zinc-400"} data-lobby-greeting="">
      <span className={onCover ? "mb-1 block text-xl font-semibold text-white sm:text-2xl" : "font-medium text-zinc-900 dark:text-zinc-100"}>{t(h < 11 ? 'myday.hiMorning' : h < 17 ? 'myday.hiDay' : 'myday.hiEvening', { name: first })}</span>
      {!onCover && ' · '}
      {line ? <span data-lobby-greeting-line="">{line}</span> : need ? t('lobby.sumNeed', { n: need, running }) : t('lobby.sumCalm', { running })}
    </p>
  );
}

const REASON: Record<AttentionReason, MessageKey> = {
  overdue: 'lobby.why.overdue',
  milestone: 'lobby.why.milestone',
  end: 'lobby.why.end',
  health: 'lobby.why.health',
  risk: 'lobby.why.risk',
  highRisk: 'lobby.why.highRisk',
  budgetDeficit: 'lobby.why.budgetDeficit',
  soon: 'lobby.why.soon',
  behind: 'lobby.why.behind',
};

/** „Needs attention“: initially four projects, red before amber, each with its reason in words */
export function AttentionLane({ projects, today }: { projects: ProjectCardDto[]; today: string }) {
  const [expanded, setExpanded] = useState(false);
  const items = projects
    .map((p) => ({ p, a: attentionOf(p, today) }))
    .filter((x): x is { p: ProjectCardDto; a: NonNullable<ReturnType<typeof attentionOf>> } => !!x.a)
    .sort((x, y) => (x.a.level === y.a.level ? Number(y.p.favorite) - Number(x.p.favorite) : x.a.level === 'red' ? -1 : 1));
  if (!items.length) return null;
  const text = (p: ProjectCardDto, r: AttentionReason) =>
    t(REASON[r], { n: p.overdueTasks, title: p.nextMilestone?.title ?? '', when: p.nextMilestone ? formatDue(p.nextMilestone.dueDate) : '' });
  return (
    <section aria-labelledby="aufmerksamkeit" className="space-y-2" data-attention="">
      <h2 id="aufmerksamkeit" className="flex items-center gap-2 text-sm font-semibold">
        <AlertTriangle className="size-4 text-amber-600" aria-hidden />
        {t('lobby.attention')}
        <span className="rounded-full bg-zinc-100 px-2 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{items.length}</span>
      </h2>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {(expanded ? items : items.slice(0, 4)).map(({ p, a }) => (
          <li key={p.id} data-attention-item={a.level}
            className={`flex flex-col gap-1 rounded-xl border-l-4 bg-white p-3 shadow-sm ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800 ${a.level === 'red' ? 'border-l-red-500' : 'border-l-amber-400'}`}>
            <Link to={homeRoute(p)} params={{ projectId: p.id }} className="flex items-center gap-2 hover:underline">
              <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: p.color ?? 'var(--color-accent)' }} />
              <span className="min-w-0 truncate text-sm font-semibold">{p.name}</span>
            </Link>
            {a.reasons.map(reason => (
              <Link key={reason}
                to={reason === 'budgetDeficit' ? '/p/$projectId/budget' : reason === 'highRisk' ? '/p/$projectId/ziele' : homeRoute(p)}
                params={{ projectId: p.id }}
                aria-label={`${p.name} · ${text(p, reason)}`}
                className={`flex min-h-8 items-center text-sm underline-offset-2 hover:underline ${a.level === 'red' ? 'text-red-700 dark:text-red-400' : 'text-amber-800 dark:text-amber-300'}`}>
                {text(p, reason)}
              </Link>
            ))}
          </li>
        ))}
      </ul>
      {items.length > 4 && (
        <button type="button" className="min-h-11 text-sm underline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t('lobby.fewerAlerts') : t('lobby.allAlerts', { n: items.length })}
        </button>
      )}
    </section>
  );
}

const HEALTH_TONE = {
  on_track: 'bg-green-50 text-green-800 ring-green-200 dark:bg-green-950/60 dark:text-green-300 dark:ring-green-900',
  at_risk: 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900',
  critical: 'bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/60 dark:text-red-300 dark:ring-red-900',
} as const;

/** Project card: picture or colour band, progress ring, time against work, next milestone, status and leads */
export function ProjectCard({ p, all, today, onFav, onMove }: { p: ProjectCardDto; all: ProjectCardDto[]; today: string; onFav: () => void; onMove: () => void }) {
  const lively = useLively();
  const total = p.openTasks + p.doneTasks;
  const pct = total ? Math.round((p.doneTasks / total) * 100) : 0;
  const late = lateReasons(p, today);
  const color = p.color ?? 'var(--color-accent)';
  const until = p.nextMilestone ? daysBetween(today, p.nextMilestone.dueDate) : null;
  // ADR 0250: without a milestone, the footer shows the last activity instead of an empty dividing line
  const activeDay = p.lastActivityAt ? new Date(p.lastActivityAt).toLocaleDateString('en-CA') : null;
  const ago = activeDay ? daysBetween(activeDay, today) : null;
  const activity = ago === null ? null : ago <= 0 ? t('lobby.activeToday') : ago === 1 ? t('lobby.activeYesterday') : ago < 30 ? t('lobby.activeDays', { n: ago }) : t('lobby.activeOn', { date: formatDue(activeDay!) });
  return (
    <Link
      to={homeRoute(p)}
      params={{ projectId: p.id }}
      className="project-card group flex h-full flex-col overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-zinc-200 transition hover:-translate-y-0.5 hover:shadow-md hover:ring-zinc-300 dark:bg-zinc-900 dark:ring-zinc-800 dark:hover:ring-zinc-700"
      data-project-card={p.id}
    >
      {/* lively: same header height for every card – cover picture or the project colour with the Werft bars */}
      {lively &&
        (p.coverUrl ? (
          <img src={p.coverUrl} alt="" loading="lazy" className="h-16 w-full object-cover" style={{ objectPosition: `50% ${p.coverFocus ?? 50}%` }} />
        ) : (
          <svg aria-hidden className="block h-16 w-full" preserveAspectRatio="xMaxYMid slice" viewBox="0 0 400 80">
            <rect width="400" height="80" style={{ fill: color }} />
            <rect width="400" height="80" fill="url(#card-sheen)" />
            <defs>
              <linearGradient id="card-sheen" x1="0" x2="1" y1="0" y2="0">
                <stop offset="0" stopColor="#000" stopOpacity="0.15" />
                <stop offset="1" stopColor="#fff" stopOpacity="0.1" />
              </linearGradient>
            </defs>
            <rect x="270" y="14" width="100" height="14" rx="7" fill="#fff" opacity="0.18" />
            <rect x="250" y="34" width="140" height="14" rx="7" fill="#fff" opacity="0.26" />
            <rect x="285" y="54" width="70" height="14" rx="7" fill="#fff" opacity="0.14" />
          </svg>
        ))}
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-start gap-2">
          {!lively && <span aria-hidden className="mt-2 size-3 shrink-0 rounded-full" style={{ background: color }} />}
          <h2 className="min-w-0 flex-1 text-base leading-snug font-semibold [overflow-wrap:anywhere]">{p.name}</h2>
          {p.series && (
            <span
              className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
              title={t('project.editionTitle', { list: all.filter((x) => x.series?.id === p.series!.id).sort((x, y) => x.series!.edition - y.series!.edition).map((x) => `${x.series!.edition}. ${x.name}`).join(' · ') })}
              data-edition={p.series.edition}
            >
              {t('project.edition', { n: p.series.edition })}
            </span>
          )}
          <button
            type="button"
            aria-label={t('lobby.moveFolder', { name: p.name })}
            title={t('lobby.moveFolder', { name: p.name })}
            onClick={(e) => (e.preventDefault(), e.stopPropagation(), onMove())}
            className="card-tool -my-2 grid size-11 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800"
            data-move-folder=""
          >
            <FolderInput className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            aria-pressed={!!p.favorite}
            aria-label={t(p.favorite ? 'lobby.unfav' : 'lobby.fav', { name: p.name })}
            title={t(p.favorite ? 'lobby.unfav' : 'lobby.fav', { name: p.name })}
            onClick={(e) => (e.preventDefault(), e.stopPropagation(), onFav())}
            className={`-my-2 -mr-2 grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 ${p.favorite ? 'text-amber-500' : 'card-tool text-zinc-400'}`}
            data-fav={p.favorite ? '1' : '0'}
          >
            <Star className="size-4" fill={p.favorite ? 'currentColor' : 'none'} aria-hidden />
          </button>
        </div>
        <div className="flex items-center gap-3">
          {total > 0 ? (
            <Ring value={p.doneTasks} max={total} size={44} stroke={5} label={t('glance.progressAlt', { pct, done: p.doneTasks, n: total })}>
              <span className="text-[11px] font-semibold tabular-nums">{pct}%</span>
            </Ring>
          ) : (
            <span aria-hidden className="grid size-11 place-items-center rounded-full border-2 border-dashed border-zinc-200 text-xs text-zinc-400 dark:border-zinc-700">0</span>
          )}
          <span className="min-w-0 text-sm">
            <span className="block text-zinc-800 dark:text-zinc-200">
              <b className="font-semibold tabular-nums">{p.openTasks}</b> {t('lobby.openWord')} · <span className="tabular-nums">{p.doneTasks}</span> {t('lobby.doneWord')}
            </span>
            {p.overdueTasks > 0 && p.phase !== 'done' && <span className="block text-xs font-medium text-red-700 dark:text-red-400">{t('portfolio.overdue', { n: p.overdueTasks })}</span>}
          </span>
          <span className="flex-1" />
          {p.health && (
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${HEALTH_TONE[p.health.kind]}`} data-card-health={p.health.kind}>
              {t(`health.${p.health.kind}` as MessageKey)}
            </span>
          )}
        </div>
        {p.startDate && p.endDate && total > 0 && p.phase !== 'done' && (
          <div>
            <TimeProgress start={p.startDate} end={p.endDate} today={today} pct={pct} label={t('hero.timeAlt', { pct })} />
            <span className="mt-1 flex justify-between text-xs text-zinc-500">
              <span>{shortDay(p.startDate, true)}</span>
              <span>{shortDay(p.endDate, true)}</span>
            </span>
          </div>
        )}
        <span className="flex-1" />
        {(p.nextMilestone || late.length > 0 || p.leads.length > 0 || activity) && (
          <div className="flex items-center gap-2 border-t border-zinc-100 pt-3 text-sm dark:border-zinc-800">
            {p.nextMilestone && p.phase !== 'done' ? (
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <Diamond className={`size-3.5 shrink-0 ${until !== null && until < 0 ? 'text-red-600' : 'text-[var(--color-accent-text)]'}`} aria-hidden />
                <span className="min-w-0 truncate">{p.nextMilestone.title}</span>
                <span className={`shrink-0 text-xs ${until !== null && until < 0 ? 'font-medium text-red-700 dark:text-red-400' : 'text-zinc-500'}`}>{until === 0 ? t('lobby.todayWord') : until === 1 ? t('lobby.tomorrowWord') : until !== null && until > 1 && until <= 30 ? t('lobby.inDays', { n: until }) : formatDue(p.nextMilestone.dueDate)}</span>
              </span>
            ) : late.length > 0 ? (
              <span className="flex flex-1 items-center gap-1 text-xs font-medium text-red-700 dark:text-red-400">
                <AlertTriangle className="size-3.5" aria-hidden />
                {t('portfolio.late')}
              </span>
            ) : activity ? (
              <span className="flex min-w-0 flex-1 items-center gap-2 text-xs text-zinc-500" data-card-activity="">
                <Activity className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{activity}</span>
              </span>
            ) : (
              <span className="flex-1" />
            )}
            {p.leads.length > 0 && (
              <span className="flex shrink-0 -space-x-1" role="img" aria-label={p.leads.map((l) => l.name).join(', ')} title={p.leads.map((l) => l.name).join(', ')}>
                {p.leads.slice(0, 3).map((l) => (
                  <Avatar key={l.userId} name={l.name} />
                ))}
              </span>
            )}
          </div>
        )}
      </div>
    </Link>
  );
}
