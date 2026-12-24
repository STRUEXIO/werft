import { useQuery } from '@tanstack/react-query';
import type { BrandingDto } from '@werft/contracts';
import { LobbyHeaderSettings, useLobbyHeader } from './LobbyHeader.js';
import { accentStyle } from '../../platform/branding.js';
import { lazy, Suspense, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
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
import { lobbyWorkspace, useRememberWorkspace } from '../../platform/lobbyWorkspace.js';
import { AttentionLane, LobbyGreeting, ProjectCard, WorkspaceSwitcher } from './LobbyParts.js';
import { inZone, useLobbyGreeting, useLobbyLayout } from './widgets/lobbyLayout.js';

// Kopieren/Vorlagen-Dialog erst beim Öffnen laden (Audit F13)
const DuplicateDialog = lazy(() => import('../project/DuplicateDialog.js').then((m) => ({ default: m.DuplicateDialog })));
// ADR 0122: Archiv getrennt geladen (Startpaket)
// Zeitachse nur bei Bedarf (Startpaket)
const Timeline = lazy(() => import('./Timeline.js').then((m) => ({ default: m.Timeline })));
// ADR 0124: persönliche Ordner getrennt geladen (Startpaket)
const FolderBar = lazy(() => import('./Folders.js').then((m) => ({ default: m.FolderBar })));
const MoveToFolder = lazy(() => import('./Folders.js').then((m) => ({ default: m.MoveToFolder })));
// ADR 0125: Papierkorb (nur Leitung) getrennt geladen
const TrashSection = lazy(() => import('./TrashSection.js').then((m) => ({ default: m.TrashSection })));
const ArchiveSection = lazy(() => import('./ArchiveSection.js').then((m) => ({ default: m.ArchiveSection })));
// ADR 0332: Widgets und ihr Editor getrennt geladen – nur wenn welche eingerichtet sind bzw. beim Anordnen
const LobbyZone = lazy(() => import('./widgets/LobbyWidgets.js').then((m) => ({ default: m.LobbyZone })));
const WidgetEditor = lazy(() => import('./widgets/WidgetEditor.js').then((m) => ({ default: m.WidgetEditor })));
const TemplateCatalog = lazy(() => import('../blueprints/TemplateCatalog.js').then((m) => ({ default: m.TemplateCatalog })));

/**
 * Lobby: einer der drei projektübergreifenden Orte. Projektkarten des gewählten Workspaces; ein neues Projekt
 * braucht nur einen Namen (Briefing, Ablauf A) und öffnet danach direkt seine Aufgabenliste.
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

/** Gäste (P15): keine Mitgliederliste, kein Workspace-Strom, keine neuen Projekte – nur ihre Projekte */
function WorkspaceLobby({ id, guest, meName, heading, cover, coverFocus, arranging, onArranged }: { id: string; guest: boolean; meName: string; heading: ReactNode; cover: string | null; coverFocus: number; arranging: boolean; onArranged: () => void }) {
  const lobby = useLobbyLayout(id);
  const greeting = useLobbyGreeting(id, !!lobby.data?.layout.aiGreeting);
  const above = inZone(lobby.data?.layout, 'above');
  const below = inZone(lobby.data?.layout, 'below');
  const members = useMembers(id, !guest);
  useWorkspaceLive(id, guest ? undefined : members.data?.cursor);
  const cards = useProjectCards(id);
  const templates = useTemplates(id, !guest);
  const [using, setUsing] = useState<{ id: string; name: string } | null>(null);
  const [catalog, setCatalog] = useState(false);
  // Vorlagen stehen in ihrem eigenen Abschnitt, nicht zwischen den laufenden Projekten (P17)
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
      const p = await api.post<ProjectDto>(`/api/workspaces/${id}/projects`, { opId: newOpId(), name: name.trim() });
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
          <form onSubmit={create} className="flex w-full items-center gap-2 sm:w-auto" data-new-project-form="">
            <label className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
              <Plus className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" aria-hidden />
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('project.new')} aria-label={t('project.name')} maxLength={120} className="rounded-full pl-8" style={cover ? { background: "white", color: "#18181b" } : undefined} />
            </label>
            {name.trim() && (
              <Button type="submit" variant="primary" busy={busy} aria-label={t('project.create')}>
                {t('project.create')}
              </Button>
            )}
            {/* ADR 0062: Vorlage verwenden – leer starten bleibt der schnellste Weg (nur ein Name) */}
            <Button type="button" variant="secondary" onClick={() => setCatalog(true)} aria-label={t('template.catalog')} data-open-catalog="" style={cover ? { background: "white", color: "#18181b" } : undefined}>
              <LayoutTemplate className="size-4" aria-hidden />
              <span className="hidden lg:inline">{t('template.catalog')}</span>
            </Button>
          </form>
        )}
      </div>
        </div>
      </div>
      {guest && <Notice>{t('lobby.guestHint')}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      <ContinueWorking workspaceId={id} />
      {/* ADR 0248: what needs attention first */}
      {projects && projects.length > 1 && <AttentionLane projects={projects} today={todayLocal()} />}
      {above.length > 0 && (
        <Suspense fallback={null}>
          <LobbyZone workspaceId={id} widgets={above} zone="above" ai={!!lobby.data?.ai} />
        </Suspense>
      )}
      {/* 0.159 (ADR 0165): Projektkarten in ihren Maßen, solange sie laden; Fehler mit Wiederholung */}
      {!projects && (cards.isError ? <LoadError onRetry={() => void cards.refetch()} /> : <ViewSkeleton kind="cards" />)}
      {projects && projects.length === 0 && !templates.data?.items.length && <Notice>{t('project.empty')}</Notice>}
      {projects && projects.length > 0 && <Portfolio workspaceId={id} projects={projects} />}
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
      {/* ADR 0122: Archiv mit Wiederherstellen – ohne Direktlink oder Projektkennung erreichbar */}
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
 * Projekte der Lobby: Karten nach Phase gruppiert oder Zeitachse; Filter nach Leitung und „im Verzug“. Klein
 * anfangen: Ansicht und Filter erst ab zwei Projekten, Gruppenköpfe erst, wenn es mehr als eine Phase gibt.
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
  // ADR 0124: Suche und Filter finden über alle Ordner hinweg; ohne Filter zeigt die Lobby die gewählte Ordnerebene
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
      /* ohne Speicher: nur für diese Sitzung */
    }
  }
  const effective = several ? view : 'cards';
  return (
    <div className="space-y-4">
      {several && (
        <div className="flex flex-wrap items-center gap-2">
          {/* ADR 0122: schnell finden – Name oder Kürzel */}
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
          // ADR 0124: Karte auf einen Ordner ziehen (Weg ohne Ziehen: Ordnerknopf an der Karte)
          draggable
          onDragStart={(e) => e.dataTransfer.setData('application/x-werft-project', p.id)}
        >
          <ProjectCard p={p} all={all} today={today} onFav={() => void toggleFavorite(p)} onMove={() => onMove(p)} />
        </li>
      ))}
    </ul>
  );
}

/** ADR 0122: Favorit umschalten – sofort sichtbar, bei Fehler neu laden */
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
 * Briefing AF14: „Weiterarbeiten“ – eine kompakte Gruppe zuletzt selbst geöffneter Inhalte (Aufgabe, Notiz, Datei,
 * Thema) mit Projekt und Art; führt direkt dorthin, bei Aufgaben auch in den zuletzt genutzten Bereich. Der Server
 * liefert nur, was noch zugänglich ist. Ergänzt die Projektübersicht, verdrängt sie nicht.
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
