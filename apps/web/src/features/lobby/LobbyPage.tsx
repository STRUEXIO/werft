import { useQuery } from '@tanstack/react-query';
import type { BrandingDto } from '@werft/contracts';
import { LobbyHeaderSettings, useLobbyHeader } from './LobbyHeader.js';
import { accentStyle } from '../../platform/branding.js';
import { lazy, Suspense, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { AlertTriangle, CalendarRange, CheckSquare, Copy, FileText, History, LayoutGrid, LayoutTemplate, MessagesSquare, NotebookText, Plus, Search, Star, Users } from 'lucide-react';
import type { ProjectCardDto, ProjectDto, RecentItemDto } from '@werft/contracts';
import { t, today as todayLocal, type MessageKey } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { keys, queryClient, useMe, useMembers, useProjectCards, useTemplates } from '../../platform/queries.js';
import { useWorkspaceLive } from '../../platform/realtime.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { FilterChip } from '../../ui/Tool.js';
import { applyFilter, byPhase, leadsOf, teamsOf, type LobbyFilter } from './portfolio.js';
import { storage } from '../../platform/storage.js';
import { lobbyWorkspace, useRememberWorkspace } from '../../platform/lobbyWorkspace.js';
import { AttentionLane, LobbyGreeting, ProjectCard, WorkspaceSwitcher } from './LobbyParts.js';
import { inZone, useLobbyGreeting, useLobbyLayout } from './widgets/lobbyLayout.js';

// Copy/template dialog only when opened loading (audit F13)
const DuplicateDialog = lazy(() => import('../project/DuplicateDialog.js').then((m) => ({ default: m.DuplicateDialog })));
// ADR 0122: Archive loaded separately (starter package)
// Timeline only if required (start package)
const SharedReview = lazy(() => import('./PortfolioReview.js').then(m => ({ default: m.SharedReview })));
const Timeline = lazy(() => import('./Timeline.js').then((m) => ({ default: m.Timeline })));
// ADR 0124: personal folders loaded separately (starter package)
const FolderBar = lazy(() => import('./Folders.js').then((m) => ({ default: m.FolderBar })));
const MoveToFolder = lazy(() => import('./Folders.js').then((m) => ({ default: m.MoveToFolder })));
// ADR 0125: Recycle bin (only line) loaded separately
const TrashSection = lazy(() => import('./TrashSection.js').then((m) => ({ default: m.TrashSection })));
const ArchiveSection = lazy(() => import('./ArchiveSection.js').then((m) => ({ default: m.ArchiveSection })));
// ADR 0332: Widgets and their editor loaded separately – only if they are set up or when arranging
const LobbyZone = lazy(() => import('./widgets/LobbyWidgets.js').then((m) => ({ default: m.LobbyZone })));
const WidgetEditor = lazy(() => import('./widgets/WidgetEditor.js').then((m) => ({ default: m.WidgetEditor })));
const TemplateCatalog = lazy(() => import('../blueprints/TemplateCatalog.js').then((m) => ({ default: m.TemplateCatalog })));

/**
 * Lobby: one of the three cross-project locations. Project cards of the selected workspace; a new project needs
 * only one name (briefing, expiration A) and then opens its task list directly.
 */
export function LobbyPage({ selected, notice }: { selected?: string; notice?: string }) {
  const me = useMe();
  const navigate = useNavigate();
  const list = me.data?.workspaces ?? [];
  const current = lobbyWorkspace(list, me.data?.user.id, selected);
  useRememberWorkspace(me.data?.user.id, current?.id);
  const appearance = useQuery({ queryKey: ['appearance', `/api/appearance/workspace/${current?.id}`], queryFn: () => api.get<BrandingDto>(`/api/appearance/workspace/${current?.id}`), enabled: !!current });

  const header = useLobbyHeader(me.data?.user.id, current?.id);
  const [arranging, setArranging] = useState(false);
  const cover = header.visible ? appearance.data?.cover?.url ?? null : null;
  const heading = (<div className="flex flex-wrap items-center gap-3">
        <h1 className={cover ? "text-sm font-semibold text-white" : "text-2xl font-semibold"}>{t('lobby.title')}</h1>
        {/* ADR 0248: styled workspace switcher instead of the browser's plain list */}
        <div className={cover ? `flex min-h-11 min-w-0 max-w-full items-center text-zinc-900 dark:text-white ${list.length < 2 ? 'rounded-lg bg-white px-2 dark:bg-zinc-900' : ''}` : 'min-w-0 max-w-full'}><WorkspaceSwitcher list={list} current={current} onPick={(w) => void navigate({ to: '/', search: { w } })} /></div>
        <span className="flex-1" />
        {current && <LobbyHeaderSettings workspaceId={current.id} guest={current.role === 'guest'} visible={header.visible} onChange={header.setVisible} onCover={!!cover} onArrange={() => setArranging(true)} />}
      </div>);

  return (
    <div className="space-y-6" style={accentStyle(appearance.data?.effective.color)}>
      {notice === 'revoked' && <Notice kind="error">{t('ws.revoked')}</Notice>}
      {notice === 'project-gone' && <Notice kind="error">{t('project.gone')}</Notice>}
      {!current ? <>{heading}<Notice>{t('lobby.noWorkspaces')}</Notice></> : <WorkspaceLobby id={current.id} guest={current.role === 'guest'} meName={me.data?.user.name ?? ''} heading={heading} cover={cover} coverFocus={appearance.data?.cover?.focus ?? 50} arranging={arranging} onArranged={() => setArranging(false)} />}
    </div>
  );
}

/** Guests (P15): no list of members, no workspace stream, no new projects – only their projects */
function WorkspaceLobby({ id, guest, meName, heading, cover, coverFocus, arranging, onArranged }: { id: string; guest: boolean; meName: string; heading: ReactNode; cover: string | null; coverFocus: number; arranging: boolean; onArranged: () => void }) {
  const shared = useSearch({ from: '/' });
  const lobby = useLobbyLayout(id);
  const greeting = useLobbyGreeting(id, !!lobby.data?.layout.aiGreeting);
  const above = inZone(lobby.data?.layout, 'above');
  const below = inZone(lobby.data?.layout, 'below');
  const members = useMembers(id, !guest);
  const me = useMe();
  const [moveCompleted, setMoveCompleted] = useState(true);
  useWorkspaceLive(id, guest ? undefined : members.data?.cursor);
  const cards = useProjectCards(id, false, true);
  const templates = useTemplates(id, !guest);
  const [using, setUsing] = useState<{ id: string; name: string } | null>(null);
  const [catalog, setCatalog] = useState(false);
  // Templates are in their own section, not between ongoing projects (P17)
  const projects = cards.data?.items.filter((p) => !p.template);
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const p = await api.post<ProjectDto>(`/api/workspaces/${id}/projects`, { opId: newOpId(), name: name.trim(), starter: { moveCompleted } });
      storage.set(`werft.start.${me.data?.user.id}.${p.id}`, true);
      void queryClient.invalidateQueries({ queryKey: keys.projectCards(id) });
      await navigate({ to: '/p/$projectId', params: { projectId: p.id } });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className={cover ? 'relative isolate overflow-hidden rounded-2xl bg-zinc-800 p-4 text-white' : 'space-y-6'} data-lobby-cover={cover ? '' : undefined}>
        {cover && <>
          <img src={cover} alt="" decoding="async" style={{ objectPosition: `50% ${coverFocus}%` }} className="pointer-events-none absolute inset-0 -z-20 size-full object-cover" />
          <div className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-r from-black/75 via-black/45 to-black/20" />
        </>}
        <div className={cover ? 'space-y-3' : 'space-y-6'}>
          {heading}
      {/* ADR 0249: greeting and a slim „new project“ field in one row – the projects get the space */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-64">{projects && meName && <LobbyGreeting name={meName} projects={projects} today={todayLocal()} onCover={!!cover} line={greeting.data?.text} />}</div>
        {!guest && (
          <form onSubmit={create} className="min-w-0 w-full sm:w-auto" data-new-project-form="">
            <div className="flex items-center gap-2">
            <label className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
              <Plus className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" aria-hidden />
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('project.new')} aria-label={t('project.name')} maxLength={120} className="rounded-full pl-8" style={cover ? { background: "white", color: "#18181b" } : undefined} />
            </label>
            {name.trim() && (
              <Button type="submit" variant="primary" busy={busy} aria-label={t('project.create')}>
                {t('project.create')}
              </Button>
            )}
            {/* ADR 0062: Using template – starting empty remains the fastest way (only a name) */}
            <Button type="button" variant="secondary" onClick={() => setCatalog(true)} aria-label={t('template.catalog')} data-open-catalog="" style={cover ? { background: "white", color: "#18181b" } : undefined}>
              <LayoutTemplate className="size-4" aria-hidden />
              <span className="hidden lg:inline">{t('template.catalog')}</span>
            </Button>
            </div>
            {name.trim() && <label className="mt-2 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={moveCompleted} onChange={e => setMoveCompleted(e.target.checked)} />
              {t('start.move')}
            </label>}
          </form>
        )}
      </div>
        </div>
      </div>
      {guest && <Notice>{projects?.length === 0 ? t('lobby.guestEmpty') : t('lobby.guestHint')}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      <ContinueWorking workspaceId={id} />
      {/* ADR 0248: what needs attention first */}
      {projects && (projects.length > 1 || projects[0]?.budgetDeficit || projects[0]?.highRisk) && <AttentionLane projects={projects} today={todayLocal()} />}
      {above.length > 0 && (
        <Suspense fallback={null}>
          <LobbyZone workspaceId={id} widgets={above} zone="above" ai={!!lobby.data?.ai} />
        </Suspense>
      )}
      {/* 0.159 (ADR 0165): Project cards in their dimensions as long as they load; error with repetition */}
      {!projects && (cards.isError ? <LoadError onRetry={() => void cards.refetch()} /> : <ViewSkeleton kind="cards" />)}
      {!guest && projects && projects.length === 0 && !templates.data?.items.length && <Notice>{t('project.empty')}</Notice>}
      {projects && (shared.portfolio ? (
        <Suspense fallback={null}>
          <SharedReview value={shared.portfolio} projects={shared.w === id && !guest ? projects : []} workspaceId={id} />
        </Suspense>
      ) : projects.length > 0 && <Portfolio workspaceId={id} projects={projects} />)}
      {below.length > 0 && (
        <Suspense fallback={null}>
          <LobbyZone workspaceId={id} widgets={below} zone="below" ai={!!lobby.data?.ai} />
        </Suspense>
      )}
      {arranging && lobby.data && (
        <Suspense fallback={null}>
          <WidgetEditor workspaceId={id} dto={lobby.data} onClose={onArranged} />
        </Suspense>
      )}
      {/* ADR 0122: Archive with recovery – accessible without direct link or project identifier */}
      <Suspense fallback={null}>
        <ArchiveSection workspaceId={id} />
        {!guest && <TrashSection workspaceId={id} />}
      </Suspense>
      {!guest && !!templates.data?.items.length && (
        <section aria-labelledby="vorlagen" className="space-y-2 pt-2">
          <h2 id="vorlagen" className="flex items-center gap-2 text-sm font-medium text-zinc-500">
            <LayoutTemplate className="size-4" aria-hidden />
            {t('template.section')}
          </h2>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {templates.data.items.map((x) => (
              <li key={x.id} className="flex items-center gap-2 rounded-xl border border-dashed border-zinc-300 px-3 py-2 dark:border-zinc-700">
                <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ background: x.color ?? 'var(--color-accent)' }} />
                {x.member ? (
                  <Link to="/p/$projectId" params={{ projectId: x.id }} className="min-w-0 flex-1 truncate hover:underline" title={t('template.open')}>
                    {x.name}
                  </Link>
                ) : (
                  <span className="min-w-0 flex-1 truncate">{x.name}</span>
                )}
                <Button variant="ghost" onClick={() => setUsing(x)} aria-label={t('template.useNamed', { name: x.name })}>
                  <Copy className="size-4" aria-hidden />
                  {t('template.use')}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {catalog && (
        <Suspense fallback={null}>
          <TemplateCatalog workspaceId={id} own={templates.data?.items ?? []} onUseOwn={(x) => (setCatalog(false), setUsing(x))} onClose={() => setCatalog(false)} />
        </Suspense>
      )}
      {using && (
        <Suspense fallback={null}>
          <DuplicateDialog open onClose={() => setUsing(null)} projectId={using.id} workspaceId={id} name={using.name} template />
        </Suspense>
      )}
      {!guest && (
        <p className="flex items-center gap-2 text-sm text-zinc-500">
          <Users className="size-4" aria-hidden />
          {members.data?.items.filter((m) => !m.suspended).length ?? '…'}
        </p>
      )}
    </div>
  );
}

/* ---------- P24: Portfolio ---------- */

type View = 'cards' | 'timeline';
const VIEW_KEY = 'werft.lobby.view';
function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'timeline' ? 'timeline' : 'cards';
  } catch {
    return 'cards';
  }
}

/**
 * Projects of the lobby: cards grouped by phase or timeline; filter by lead and “under delay”. Start small:
 * view and filter only from two projects, group heads only if there is more than one phase.
 */
function Portfolio({ workspaceId, projects }: { workspaceId: string; projects: ProjectCardDto[] }) {
  const [view, setViewState] = useState<View>(savedView);
  const [filter, setFilter] = useState<LobbyFilter>({ lead: null, late: false, q: '', team: null, fav: false });
  const today = todayLocal();
  const leads = leadsOf(projects);
  const teams = teamsOf(projects);
  const anyFav = projects.some((p) => p.favorite);
  const [folder, setFolder] = useState<string | null>(null);
  const [moving, setMoving] = useState<ProjectCardDto | null>(null);
  // ADR 0124: Search and filter find across all folders; without filter, the lobby shows the selected folder level
  const filtering = !!(filter.q?.trim() || filter.fav || filter.team || filter.lead || filter.late);
  const found = applyFilter(projects, filter, today);
  const shown = filtering ? found : found.filter((p) => (p.folderId ?? null) === folder);
  const groups = byPhase(shown);
  const several = projects.length >= 2;
  function setView(v: View) {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* without memory: only for this session */
    }
  }
  const effective = several ? view : 'cards';
  return (
    <div className="space-y-4">
      {several && (
        <div className="flex flex-wrap items-center gap-2">
          {/* ADR 0122: find quickly – name or abbreviation */}
          <label className="relative min-w-40 flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" aria-hidden />
            <Input value={filter.q ?? ''} onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))} placeholder={t('lobby.search')} aria-label={t('lobby.search')} className="pl-8" data-lobby-search="" />
          </label>
          <div role="radiogroup" aria-label={t('portfolio.view')} className="inline-flex rounded-lg border border-zinc-200 p-0.5 dark:border-zinc-800">
            {(
              [
                ['cards', LayoutGrid],
                ['timeline', CalendarRange],
              ] as const
            ).map(([v, Icon]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={effective === v}
                onClick={() => setView(v)}
                className={`inline-flex min-h-10 items-center gap-2 rounded-md px-3 text-sm ${effective === v ? 'bg-zinc-100 font-medium dark:bg-zinc-800' : 'text-zinc-600 dark:text-zinc-400'}`}
              >
                <Icon className="size-4" aria-hidden />
                {t(`portfolio.${v}` as MessageKey)}
              </button>
            ))}
          </div>
          {leads.length > 1 && (
            <Select aria-label={t('portfolio.lead')} value={filter.lead ?? ''} onChange={(e) => setFilter((f) => ({ ...f, lead: e.target.value || null }))} className="min-w-0 max-w-full">
              <option value="">{t('portfolio.allLeads')}</option>
              {leads.map((l) => (
                <option key={l.userId} value={l.userId}>
                  {l.name}
                </option>
              ))}
            </Select>
          )}
          {teams.length > 0 && (
            <Select aria-label={t('lobby.team')} value={filter.team ?? ''} onChange={(e) => setFilter((f) => ({ ...f, team: e.target.value || null }))} className="min-w-0 max-w-full" data-lobby-team="">
              <option value="">{t('lobby.allTeams')}</option>
              {teams.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          )}
          {/* ADR 0249: filters as chips (like in the tools) instead of bare checkboxes */}
          <FilterChip pressed={filter.late} onToggle={() => setFilter((f) => ({ ...f, late: !f.late }))} data-lobby-late="">
            <AlertTriangle className="size-3.5 text-red-600" aria-hidden />
            {t('portfolio.onlyLate')}
          </FilterChip>
          {anyFav && (
            <FilterChip pressed={!!filter.fav} onToggle={() => setFilter((f) => ({ ...f, fav: !f.fav }))} data-lobby-fav="">
              <Star className="size-3.5 text-amber-500" fill="currentColor" aria-hidden />
              {t('lobby.onlyFav')}
            </FilterChip>
          )}
        </div>
      )}
      {(several || projects.some((p) => p.folderId)) && !filtering && (
        <Suspense fallback={null}>
          <FolderBar workspaceId={workspaceId} current={folder} onOpen={setFolder} projects={projects} />
        </Suspense>
      )}
      {shown.length === 0 && filtering && <Notice>{t('portfolio.noneMatch')}</Notice>}
      {shown.length === 0 && !filtering && folder && <p className="text-sm text-zinc-500">{t('folders.empty')}</p>}
      {moving && (
        <Suspense fallback={null}>
          <MoveToFolder project={moving} onClose={() => setMoving(null)} />
        </Suspense>
      )}
      {effective === 'timeline' ? (
        shown.length > 0 && (
          <Suspense fallback={null}>
            <Timeline workspaceId={workspaceId} projects={shown.filter((p) => p.phase !== 'done')} />
          </Suspense>
        )
      ) : (
        groups.map((g) =>
          g.phase === 'done' && groups.length > 1 ? (
            <details key={g.phase} className="group">
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-zinc-500">{t('portfolio.showDone', { n: g.items.length })}</summary>
              <CardGrid items={g.items} all={projects} today={today} onMove={setMoving} />
            </details>
          ) : (
            <section key={g.phase} aria-label={t(`phase.${g.phase}` as MessageKey)} className="space-y-2">
              {groups.length > 1 && <h2 className="text-sm font-medium text-zinc-500">{t(`phase.${g.phase}` as MessageKey)}</h2>}
              <CardGrid items={g.items} all={projects} today={today} onMove={setMoving} />
            </section>
          ),
        )
      )}
    </div>
  );
}


function CardGrid({ items, all, today, onMove }: { items: ProjectCardDto[]; all: ProjectCardDto[]; today: string; onMove: (p: ProjectCardDto) => void }) {
  // ADR 0248: favourites first within their group
  const sorted = [...items].sort((a, b) => Number(b.favorite) - Number(a.favorite));
  return (
    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {sorted.map((p) => (
        <li
          key={p.id}
          // ADR 0124: Drag card to a folder (Way without drag: folder button on the card)
          draggable
          onDragStart={(e) => e.dataTransfer.setData('application/x-werft-project', p.id)}
        >
          <ProjectCard p={p} all={all} today={today} onFav={() => void toggleFavorite(p)} onMove={() => onMove(p)} />
        </li>
      ))}
    </ul>
  );
}

/** ADR 0122: Switch Favorite – instantly visible, reload in case of errors */
async function toggleFavorite(p: ProjectCardDto) {
  const on = !p.favorite;
  queryClient.setQueriesData<{ items: ProjectCardDto[] }>({ queryKey: ['ws', p.workspaceId] }, (old) => (old?.items ? { ...old, items: old.items.map((x) => (x.id === p.id ? { ...x, favorite: on } : x)) } : old));
  try {
    await api.put(`/api/projects/${p.id}/favorite`, { opId: newOpId(), on });
  } finally {
    void queryClient.invalidateQueries({ queryKey: keys.projectCards(p.workspaceId) });
  }
}

/**
 * Briefing AF14: “Continue working” – a compact group of recently opened content (task, note, file, topic) with
 * project and type; leads directly there, for tasks also in the last used area. The server only delivers what
 * is still accessible.
 */
function ContinueWorking({ workspaceId }: { workspaceId: string }) {
  const q = useQuery({ queryKey: ['recent', workspaceId], queryFn: () => api.get<{ items: RecentItemDto[] }>(`/api/me/recent?workspace=${workspaceId}`), staleTime: 30_000 });
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  const ICON = { task: CheckSquare, page: NotebookText, file: FileText, topic: MessagesSquare } as const;
  const target = (x: RecentItemDto) =>
    x.kind === 'task'
      ? { to: '/p/$projectId' as const, search: { aufgabe: x.id, ...(x.context ? { aufgabenbereich: x.context } : {}) } }
      : x.kind === 'page'
        ? { to: '/p/$projectId/notizen' as const, search: { seite: x.id } }
        : x.kind === 'file'
          ? { to: '/p/$projectId/dateien' as const, search: { datei: x.id } }
          : { to: '/p/$projectId/gespraeche' as const, search: { thema: x.id } };
  return (
    <section aria-labelledby="weiterarbeiten" className="space-y-2">
      <h2 id="weiterarbeiten" className="flex items-center gap-2 text-sm font-medium text-zinc-500">
        <History className="size-4" aria-hidden /> {t('recent.title')}
      </h2>
      {/* ADR 0248/0249: compact chips that wrap onto further lines – no scroll bar; clearly different from the cards */}
      <ul className="flex flex-wrap gap-2">
        {items.map((x) => {
          const Icon = ICON[x.kind];
          const to = target(x);
          return (
            <li key={`${x.kind}:${x.id}`} className="min-w-0 max-w-full">
              <Link
                to={to.to}
                params={{ projectId: x.projectId }}
                search={to.search as never}
                className="flex min-h-11 max-w-72 items-center gap-2 rounded-full bg-zinc-100 py-1 pr-4 pl-1 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700"
                title={`${t(`recent.kind.${x.kind}`)} · ${x.projectName}`}
              >
                <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-white text-[var(--color-accent-text)] shadow-sm dark:bg-zinc-900">
                  <Icon className="size-4" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium leading-tight">{x.title || t('recent.untitled')}</span>
                  <span className="block truncate text-xs leading-tight text-zinc-500">{x.projectName}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
